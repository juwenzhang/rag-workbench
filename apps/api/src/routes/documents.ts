import { createHash } from "node:crypto";
import type { MultipartFile } from "@fastify/multipart";
import type { DocumentChunk, DocumentRecord } from "@rag/contracts";
import type { FastifyInstance } from "fastify";
import { bumpWorkspaceRev } from "../cache/keys.js";
import { env } from "../config/env.js";
import {
  findDocumentByHash,
  getDocument,
  getDocumentText,
  listDocuments,
  markSourcesMissing,
  requeueDocument,
} from "../db/documents.js";
import { pool } from "../db/pool.js";
import { EmptyDocumentError, parserRegistry, UnsupportedDocumentTypeError } from "../documents/parsers.js";
import { cancelIndexJob, enqueueIndexJob } from "../queue/index.js";
import { createQueuedDocument } from "../rag/indexing.js";
import { EMBEDDING_MODEL_ID, fetchDocumentChunks } from "../rag/vector-store.js";
import { activeWorkspace } from "./context.js";

function safeFilename(input: string): string {
  const basename = input.replaceAll("\\", "/").split("/").pop() ?? "document";
  return (
    basename
      // biome-ignore lint/suspicious/noControlCharactersInRegex: strips control chars from untrusted filenames on purpose.
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim()
      .slice(0, 180) || "document"
  );
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;

/**
 * Postgres unique-violation. Reached when two identical uploads race past the
 * dedup lookup and the partial unique index rejects the second insert — the
 * loser should answer with the row that won rather than with a 500.
 */
function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505";
}

/**
 * True when a ready document's vectors came from a different embedding model, so
 * they are excluded from retrieval and the document is effectively missing from
 * answers until it is re-embedded.
 *
 * A null model means "indexed before the field existed" and counts as current,
 * matching how the vector filter treats unlabelled points.
 */
function isStaleEmbedding(document: DocumentRecord): boolean {
  return (
    document.status === "ready" && document.embeddingModel !== null && document.embeddingModel !== EMBEDDING_MODEL_ID
  );
}

/**
 * Response for an upload whose content already exists in this knowledge base.
 *
 * A content match is only a real "秒传" when the stored vectors live in the
 * current embedding space. Otherwise the reusable part is the parsed text alone:
 * the vectors are worthless, so the document is queued for re-embedding and the
 * answer says so instead of claiming a fully processed document exists.
 */
async function reuseExisting(input: {
  existing: DocumentRecord;
  workspaceId: string;
  matched: "bytes" | "text";
}): Promise<{ document: DocumentRecord; message: string; deduplicated: true; reindexed: boolean }> {
  const { existing, workspaceId, matched } = input;
  const name = `「${existing.filename}」`;

  if (isStaleEmbedding(existing)) {
    const requeued = await requeueDocument(existing.id, workspaceId);
    if (requeued) {
      await enqueueIndexJob({ documentId: requeued.id, workspaceId }, { replace: true });
      // The document leaves the searchable set until it is re-embedded, so
      // answers cached against the previous set must not be replayed.
      await bumpWorkspaceRev(workspaceId);
      return {
        document: requeued,
        message: `${name}的内容已经存在，但此前由「${existing.embeddingModel}」索引，与当前模型不是同一个向量空间，已重新排队按当前模型重建向量。`,
        deduplicated: true,
        reindexed: true,
      };
    }
  }

  return {
    document: existing,
    message:
      matched === "bytes"
        ? `${name}已经在这个知识库里了，已直接复用，无需重新解析和向量化。`
        : `${name}的内容已经在这个知识库里了，已直接复用，无需重新向量化。`,
    deduplicated: true,
    reindexed: false,
  };
}

export async function registerDocumentRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/documents", async (request) => {
    const workspace = await activeWorkspace(request);
    const documents = await listDocuments(workspace.id);
    return {
      // Staleness is decided here rather than in the browser: the server is the
      // only side that knows which model is currently indexing.
      documents: documents.map((document) => ({ ...document, embeddingStale: isStaleEmbedding(document) })),
      workspaceId: workspace.id,
      embeddingModel: EMBEDDING_MODEL_ID,
    };
  });

  app.post("/api/documents/upload", async (request, reply) => {
    let part: MultipartFile | undefined;
    try {
      part = await request.file({ limits: { files: 1, fileSize: env.UPLOAD_MAX_BYTES } });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(413).send({ error: "upload_limit_exceeded", message, requestId: request.id });
    }

    if (!part) {
      return reply
        .code(400)
        .send({ error: "file_required", message: "Please attach one document file.", requestId: request.id });
    }

    const filename = safeFilename(part.filename);
    let buffer: Buffer;
    try {
      buffer = await part.toBuffer();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(413).send({ error: "upload_limit_exceeded", message, requestId: request.id });
    }

    // Hash the raw bytes before anything expensive, so an identical file can be
    // answered instantly — no parse, no chunking, no embedding ("秒传").
    const contentHash = createHash("sha256").update(buffer).digest("hex");
    let textHash = "";
    let workspaceId = "";

    try {
      const workspace = await activeWorkspace(request);
      workspaceId = workspace.id;

      const existing = await findDocumentByHash(workspace.id, contentHash);
      if (existing) {
        request.log.info(
          { event: "document.deduplicated", documentId: existing.id, workspaceId: workspace.id, filename, contentHash },
          "Upload matched an existing document by content hash",
        );
        return reply.code(200).send(await reuseExisting({ existing, workspaceId: workspace.id, matched: "bytes" }));
      }

      const parsed = await parserRegistry.parse(filename, buffer);
      if (parsed.text.length > 1_500_000) {
        return reply.code(413).send({
          error: "document_text_too_large",
          message: "Extracted text is too large (maximum 1.5 million characters).",
          requestId: request.id,
        });
      }

      /**
       * Hash the parsed text as well. Raw bytes are never retained, so this is the
       * only key that can recognise documents uploaded before hashing existed —
       * and it still saves the expensive half (chunking + embedding).
       */
      textHash = createHash("sha256").update(parsed.text).digest("hex");
      const existingByText = await findDocumentByHash(workspace.id, textHash);
      if (existingByText) {
        request.log.info(
          {
            event: "document.deduplicated",
            documentId: existingByText.id,
            workspaceId: workspace.id,
            filename,
            textHash,
          },
          "Upload matched an existing document by text hash",
        );
        return reply
          .code(200)
          .send(await reuseExisting({ existing: existingByText, workspaceId: workspace.id, matched: "text" }));
      }

      const id = await createQueuedDocument({
        workspaceId: workspace.id,
        filename,
        mediaType: parsed.mediaType,
        byteSize: buffer.byteLength,
        content: parsed.text,
        contentHash,
        textHash,
      });
      const document = await getDocument(id, workspace.id);
      if (!document) throw new Error("The document row could not be loaded after insert.");

      // The row is durable first; handing it to Redis is the scheduling step, so a
      // Redis outage can never make us lose the document itself.
      await enqueueIndexJob({ documentId: id, workspaceId: workspace.id });

      request.log.info(
        { event: "document.uploaded", documentId: id, workspaceId: workspace.id, filename, bytes: buffer.byteLength },
        "Document accepted for indexing",
      );
      return reply.code(202).send({
        document,
        message: "Upload accepted. Indexing runs in the background.",
        deduplicated: false,
        reindexed: false,
      });
    } catch (error) {
      // A concurrent identical upload won the race: answer with its row.
      if (isUniqueViolation(error) && workspaceId) {
        const winner =
          (await findDocumentByHash(workspaceId, contentHash).catch(() => null)) ??
          (textHash ? await findDocumentByHash(workspaceId, textHash).catch(() => null) : null);
        if (winner) {
          return reply.code(200).send(await reuseExisting({ existing: winner, workspaceId, matched: "bytes" }));
        }
      }
      if (error instanceof UnsupportedDocumentTypeError) {
        return reply
          .code(415)
          .send({ error: "unsupported_document_type", message: error.message, requestId: request.id });
      }
      if (error instanceof EmptyDocumentError) {
        return reply.code(422).send({ error: "empty_document", message: error.message, requestId: request.id });
      }
      request.log.error({ err: error, requestId: request.id }, "Document extraction or enqueue failed");
      return reply.code(500).send({
        error: "document_upload_failed",
        message: "Could not extract or queue the document.",
        requestId: request.id,
      });
    }
  });

  // Read-only preview: the parsed text plus the chunks that are actually searchable.
  app.get<{ Params: { id: string } }>("/api/documents/:id/content", async (request, reply) => {
    const id = request.params.id;
    if (!UUID_PATTERN.test(id)) {
      return reply
        .code(400)
        .send({ error: "invalid_document_id", message: "Document ID must be a UUID.", requestId: request.id });
    }

    const workspace = await activeWorkspace(request);
    const document = await getDocument(id, workspace.id);
    if (!document)
      return reply.code(404).send({ error: "not_found", message: "Document not found.", requestId: request.id });

    const text = await getDocumentText(id, workspace.id);
    let chunks: DocumentChunk[] = [];
    let chunksAvailable = false;
    if (document.status === "ready") {
      try {
        chunks = (await fetchDocumentChunks(id, workspace.id)).map((chunk) => ({
          chunkIndex: chunk.chunkIndex,
          content: chunk.content,
          characters: chunk.content.length,
        }));
        chunksAvailable = chunks.length > 0;
      } catch (error) {
        request.log.warn({ err: error, documentId: id }, "Chunk preview unavailable");
      }
    }

    return reply.send({
      documentId: document.id,
      workspaceId: workspace.id,
      filename: document.filename,
      mediaType: document.mediaType,
      status: document.status,
      chunkCount: document.chunkCount,
      text: text ?? "",
      chunks,
      chunksAvailable,
    });
  });

  app.post<{ Params: { id: string } }>("/api/documents/:id/retry", async (request, reply) => {
    const id = request.params.id;
    if (!UUID_PATTERN.test(id)) {
      return reply
        .code(400)
        .send({ error: "invalid_document_id", message: "Document ID must be a UUID.", requestId: request.id });
    }
    const workspace = await activeWorkspace(request);
    const document = await requeueDocument(id, workspace.id);
    if (!document) {
      return reply.code(409).send({
        error: "document_not_retryable",
        message: "Document does not exist, or is not in a state that can be re-indexed (failed or ready).",
        requestId: request.id,
      });
    }
    // Replace the old job so a manual retry starts a fresh attempt sequence.
    await enqueueIndexJob({ documentId: document.id, workspaceId: workspace.id }, { replace: true });
    return reply.code(202).send({ document, message: "Document queued for re-indexing." });
  });

  app.delete<{ Params: { id: string } }>("/api/documents/:id", async (request, reply) => {
    const id = request.params.id;
    if (!UUID_PATTERN.test(id)) {
      return reply
        .code(400)
        .send({ error: "invalid_document_id", message: "Document ID must be a UUID.", requestId: request.id });
    }

    const workspace = await activeWorkspace(request);
    const existing = await getDocument(id, workspace.id);
    if (!existing)
      return reply.code(404).send({ error: "not_found", message: "Document not found.", requestId: request.id });
    if (existing.status === "indexing") {
      return reply.code(409).send({
        error: "document_is_indexing",
        message: "Wait for indexing to finish before deleting this document.",
        requestId: request.id,
      });
    }

    // Deletion is scoped to the knowledge base, so one workspace cannot remove
    // another's rows even if ids were guessed.
    const hidden = await pool.query(
      `UPDATE documents SET status = 'deleting', updated_at = NOW()
       WHERE id = $1 AND workspace_id = $2 AND status IN ('queued', 'ready', 'failed', 'delete_failed') RETURNING id`,
      [id, workspace.id],
    );
    if (hidden.rowCount === 0) {
      return reply.code(409).send({
        error: "document_state_changed",
        message: "Document state changed while deleting. Refresh and try again.",
        requestId: request.id,
      });
    }
    // Drop any pending/duplicate job so the row cannot be picked up mid-delete.
    await cancelIndexJob(id);
    const { deleteVectorsForDocument } = await import("../rag/vector-store.js");
    try {
      await deleteVectorsForDocument(id, workspace.id);
      await pool.query(`DELETE FROM documents WHERE id = $1 AND workspace_id = $2`, [id, workspace.id]);
      // Its chunks are gone: retire cached answers that still cite this document,
      // and flag the citations older answers already recorded.
      await bumpWorkspaceRev(workspace.id);
      await markSourcesMissing(id, workspace.id);
      return reply.code(204).send();
    } catch (error) {
      request.log.error({ err: error, documentId: id }, "Document vector deletion failed");
      await pool.query(
        `UPDATE documents SET status = 'delete_failed', error_message = $2, updated_at = NOW() WHERE id = $1`,
        [id, error instanceof Error ? error.message.slice(0, 2000) : String(error)],
      );
      return reply.code(503).send({
        error: "delete_failed",
        message: "Vector deletion did not complete. The document is excluded from retrieval; try deleting again later.",
        requestId: request.id,
      });
    }
  });
}
