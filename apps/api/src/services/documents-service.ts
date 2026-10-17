import { createHash } from "node:crypto";
import type { DocumentChunk, DocumentRecord } from "@rag/contracts";
import { bumpWorkspaceGeneration } from "../cache/workspace-generation";
import {
  deleteDocumentRow,
  findDocumentByHash,
  getDocument,
  getDocumentText,
  listDocuments,
  markDocumentDeleteFailed,
  markDocumentDeleting,
  markSourcesMissing,
  requeueDocument,
} from "../db/documents";
import { EmptyDocumentError, parserRegistry, UnsupportedDocumentTypeError } from "../documents/parsers";
import { cancelIndexJob, enqueueIndexJob } from "../queue/index";
import { createQueuedDocument } from "../rag/indexing";
import { EMBEDDING_MODEL_ID, fetchDocumentChunks } from "../rag/vector-store";
import type { ServiceContext } from "./context";
import { conflict, notFound, tooLarge, unavailable, unprocessable, unsupported } from "./errors";
import { assertUuid } from "./ids";
import { resolveActiveWorkspace } from "./workspaces-service";

/**
 * Document lifecycle: upload (with content de-duplication), listing, preview,
 * re-indexing and deletion.
 *
 * The vector store is part of the truth here — a row without vectors is not
 * searchable, and vectors without a row are garbage — so the two are always kept
 * in step from this one place.
 */

/** Guard rail on what extraction may produce, well below what a context window holds. */
const MAX_EXTRACTED_CHARS = 1_500_000;

export interface UploadResult {
  document: DocumentRecord;
  message: string;
  deduplicated: boolean;
  reindexed: boolean;
}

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

/**
 * Postgres unique-violation. Reached when two identical uploads race past the
 * dedup lookup and the partial unique index rejects the second insert — the
 * loser should answer with the row that won rather than with a 500.
 */
function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505";
}

function assertDocumentId(id: string): void {
  assertUuid(id, "invalid_document_id", "Document ID");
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
}): Promise<UploadResult> {
  const { existing, workspaceId, matched } = input;
  const name = `「${existing.filename}」`;

  if (isStaleEmbedding(existing)) {
    const requeued = await requeueDocument(existing.id, workspaceId);
    if (requeued) {
      await enqueueIndexJob({ documentId: requeued.id, workspaceId }, { replace: true });
      // The document leaves the searchable set until it is re-embedded, so
      // answers cached against the previous set must not be replayed.
      await bumpWorkspaceGeneration(workspaceId);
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

/**
 * Accept one uploaded file.
 *
 * Hashing happens before anything expensive, so an identical file is answered
 * without parsing, chunking or embedding it a second time ("秒传").
 */
export async function uploadDocument(
  ctx: ServiceContext,
  input: { filename: string; buffer: Buffer },
): Promise<UploadResult> {
  const workspace = await resolveActiveWorkspace(ctx);
  const filename = safeFilename(input.filename);
  const { buffer } = input;
  const contentHash = createHash("sha256").update(buffer).digest("hex");
  let textHash = "";

  try {
    const existing = await findDocumentByHash(workspace.id, contentHash);
    if (existing) {
      ctx.logger.info(
        { event: "document.deduplicated", documentId: existing.id, workspaceId: workspace.id, filename, contentHash },
        "Upload matched an existing document by content hash",
      );
      return await reuseExisting({ existing, workspaceId: workspace.id, matched: "bytes" });
    }

    const parsed = await parserRegistry.parse(filename, buffer);
    if (parsed.text.length > MAX_EXTRACTED_CHARS) {
      throw tooLarge("document_text_too_large", "Extracted text is too large (maximum 1.5 million characters).");
    }

    /**
     * Hash the parsed text as well. Raw bytes are never retained, so this is the
     * only key that can recognise documents uploaded before hashing existed —
     * and it still saves the expensive half (chunking + embedding).
     */
    textHash = createHash("sha256").update(parsed.text).digest("hex");
    const existingByText = await findDocumentByHash(workspace.id, textHash);
    if (existingByText) {
      ctx.logger.info(
        {
          event: "document.deduplicated",
          documentId: existingByText.id,
          workspaceId: workspace.id,
          filename,
          textHash,
        },
        "Upload matched an existing document by text hash",
      );
      return await reuseExisting({ existing: existingByText, workspaceId: workspace.id, matched: "text" });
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

    ctx.logger.info(
      { event: "document.uploaded", documentId: id, workspaceId: workspace.id, filename, bytes: buffer.byteLength },
      "Document accepted for indexing",
    );
    return {
      document,
      message: "Upload accepted. Indexing runs in the background.",
      deduplicated: false,
      reindexed: false,
    };
  } catch (error) {
    // A concurrent identical upload won the race: answer with its row.
    if (isUniqueViolation(error)) {
      const winner =
        (await findDocumentByHash(workspace.id, contentHash).catch(() => null)) ??
        (textHash ? await findDocumentByHash(workspace.id, textHash).catch(() => null) : null);
      if (winner) return reuseExisting({ existing: winner, workspaceId: workspace.id, matched: "bytes" });
    }
    if (error instanceof UnsupportedDocumentTypeError) throw unsupported("unsupported_document_type", error.message);
    if (error instanceof EmptyDocumentError) throw unprocessable("empty_document", error.message);
    throw error;
  }
}

/** Everything the sidebar lists, with staleness resolved server-side. */
export async function listWorkspaceDocuments(ctx: ServiceContext): Promise<{
  documents: (DocumentRecord & { embeddingStale: boolean })[];
  workspaceId: string;
  embeddingModel: string;
}> {
  const workspace = await resolveActiveWorkspace(ctx);
  const documents = await listDocuments(workspace.id);
  return {
    // Staleness is decided here rather than in the browser: the server is the
    // only side that knows which model is currently indexing.
    documents: documents.map((document) => ({ ...document, embeddingStale: isStaleEmbedding(document) })),
    workspaceId: workspace.id,
    embeddingModel: EMBEDDING_MODEL_ID,
  };
}

/** Parsed text plus the chunks that retrieval would actually match. */
export async function readDocumentContent(
  ctx: ServiceContext,
  id: string,
): Promise<{
  documentId: string;
  workspaceId: string;
  filename: string;
  mediaType: string;
  status: DocumentRecord["status"];
  chunkCount: number;
  text: string;
  chunks: DocumentChunk[];
  chunksAvailable: boolean;
}> {
  assertDocumentId(id);
  const workspace = await resolveActiveWorkspace(ctx);
  const document = await getDocument(id, workspace.id);
  if (!document) throw notFound("not_found", "Document not found.");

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
      ctx.logger.warn({ err: error, documentId: id }, "Chunk preview unavailable");
    }
  }

  return {
    documentId: document.id,
    workspaceId: workspace.id,
    filename: document.filename,
    mediaType: document.mediaType,
    status: document.status,
    chunkCount: document.chunkCount,
    text: text ?? "",
    chunks,
    chunksAvailable,
  };
}

/** Queue a document for indexing: a failed attempt, or one built by a retired model. */
export async function reindexDocument(
  ctx: ServiceContext,
  id: string,
): Promise<{ document: DocumentRecord; message: string }> {
  assertDocumentId(id);
  const workspace = await resolveActiveWorkspace(ctx);
  const document = await requeueDocument(id, workspace.id);
  if (!document) {
    throw conflict(
      "document_not_retryable",
      "Document does not exist, or is not in a state that can be re-indexed (failed or ready).",
    );
  }
  // Replace the old job so a manual retry starts a fresh attempt sequence.
  await enqueueIndexJob({ documentId: document.id, workspaceId: workspace.id }, { replace: true });
  return { document, message: "Document queued for re-indexing." };
}

export async function removeDocument(ctx: ServiceContext, id: string): Promise<void> {
  assertDocumentId(id);
  const workspace = await resolveActiveWorkspace(ctx);
  const existing = await getDocument(id, workspace.id);
  if (!existing) throw notFound("not_found", "Document not found.");
  if (existing.status === "indexing") {
    throw conflict("document_is_indexing", "Wait for indexing to finish before deleting this document.");
  }

  // Claim the row first: deletion is scoped to the knowledge base, and a row that
  // moved under us (already deleting, or gone) must not be acted on.
  if (!(await markDocumentDeleting(id, workspace.id))) {
    throw conflict("document_state_changed", "Document state changed while deleting. Refresh and try again.");
  }
  // Drop any pending/duplicate job so the row cannot be picked up mid-delete.
  await cancelIndexJob(id);

  try {
    const { deleteVectorsForDocument } = await import("../rag/vector-store");
    await deleteVectorsForDocument(id, workspace.id);
    await deleteDocumentRow(id, workspace.id);
    // Its chunks are gone: retire cached answers that still cite this document,
    // and flag the citations older answers already recorded.
    await bumpWorkspaceGeneration(workspace.id);
    await markSourcesMissing(id, workspace.id);
  } catch (error) {
    ctx.logger.error({ err: error, documentId: id }, "Document vector deletion failed");
    await markDocumentDeleteFailed(id, error instanceof Error ? error.message : String(error));
    throw unavailable(
      "delete_failed",
      "Vector deletion did not complete. The document is excluded from retrieval; try deleting again later.",
    );
  }
}
