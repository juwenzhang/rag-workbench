import type { MultipartFile } from "@fastify/multipart";
import type { FastifyInstance } from "fastify";
import { env } from "../config/env";
import {
  listWorkspaceDocuments,
  readDocumentContent,
  reindexDocument,
  removeDocument,
  uploadDocument,
} from "../services/documents-service";
import { serviceContext } from "./context";
import { sendError } from "./reply";

/**
 * HTTP adapter for documents.
 *
 * Reading the multipart stream belongs here — it is the request body, not a
 * business fact. Everything after `toBuffer()` (hashing, de-duplication, parsing,
 * queueing, vector cleanup) lives in the service.
 */
export async function registerDocumentRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/documents", async (request) => listWorkspaceDocuments(serviceContext(request)));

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

    let buffer: Buffer;
    try {
      buffer = await part.toBuffer();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(413).send({ error: "upload_limit_exceeded", message, requestId: request.id });
    }

    try {
      const result = await uploadDocument(serviceContext(request), { filename: part.filename, buffer });
      // 200 = the content already existed and was reused; 202 = accepted for indexing.
      return reply.code(result.deduplicated ? 200 : 202).send(result);
    } catch (error) {
      return sendError(reply, request, error, {
        statusCode: 500,
        code: "document_upload_failed",
        message: "Could not extract or queue the document.",
      });
    }
  });

  // Read-only preview: the parsed text plus the chunks that are actually searchable.
  app.get<{ Params: { id: string } }>("/api/documents/:id/content", async (request, reply) => {
    try {
      return reply.send(await readDocumentContent(serviceContext(request), request.params.id));
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/documents/:id/retry", async (request, reply) => {
    try {
      return reply.code(202).send(await reindexDocument(serviceContext(request), request.params.id));
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/documents/:id", async (request, reply) => {
    try {
      await removeDocument(serviceContext(request), request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return sendError(reply, request, error);
    }
  });
}
