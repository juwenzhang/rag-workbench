import type { Workspace } from "@rag/contracts";
import { createWorkspaceSchema, updateWorkspaceSchema } from "@rag/contracts";
import type { FastifyInstance } from "fastify";
import { invalidateWorkspaceList, listCacheKeys, readListCache, writeListCache } from "../cache/keys.js";
import { listDocumentIds } from "../db/documents.js";
import {
  createWorkspace,
  deleteWorkspace,
  ensureDefaultWorkspace,
  getWorkspace,
  listWorkspaces,
  updateWorkspace,
} from "../db/workspaces.js";
import { deleteVectorsForDocument } from "../rag/vector-store.js";
import { ownerOf } from "./context.js";

export async function registerWorkspaceRoutes(app: FastifyInstance): Promise<void> {
  // Always non-empty: an owner gets a default base created on first contact.
  app.get("/api/workspaces", async (request) => {
    const owner = ownerOf(request);
    const key = listCacheKeys.workspaces(owner);
    /**
     * Read the cache first. The default base is only created on a miss, when the
     * list is empty anyway — so there is nothing stale to drop. Invalidating on
     * every read (as before) deleted the key moments before reading it back, so
     * this cache could never register a hit.
     */
    const cached = await readListCache<{ workspaces: Workspace[] }>(key);
    if (cached && cached.workspaces.length > 0) return cached;

    await ensureDefaultWorkspace(owner);
    const payload = { workspaces: await listWorkspaces(owner) };
    await writeListCache(key, payload);
    return payload;
  });

  app.post("/api/workspaces", async (request, reply) => {
    const parsed = createWorkspaceSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_workspace_request",
        message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
        requestId: request.id,
      });
    }
    const owner = ownerOf(request);
    const existing = await listWorkspaces(owner);
    if (existing.some((workspace) => workspace.name === parsed.data.name)) {
      return reply.code(409).send({
        error: "workspace_name_taken",
        message: `已经有一个叫「${parsed.data.name}」的知识库了，换一个名字吧。`,
        requestId: request.id,
      });
    }
    const workspace = await createWorkspace(owner, parsed.data.name, parsed.data.description);
    await invalidateWorkspaceList(owner);
    return reply.code(201).send({ workspace });
  });

  app.patch<{ Params: { id: string } }>("/api/workspaces/:id", async (request, reply) => {
    const parsed = updateWorkspaceSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_workspace_request",
        message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
        requestId: request.id,
      });
    }
    const patch: { name?: string; description?: string } = {};
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.description !== undefined) patch.description = parsed.data.description;
    const workspace = await updateWorkspace(request.params.id, ownerOf(request), patch);
    if (!workspace) {
      return reply
        .code(404)
        .send({ error: "workspace_not_found", message: "Knowledge base not found.", requestId: request.id });
    }
    await invalidateWorkspaceList(ownerOf(request));
    return reply.send({ workspace });
  });

  app.delete<{ Params: { id: string } }>("/api/workspaces/:id", async (request, reply) => {
    const owner = ownerOf(request);
    const target = await getWorkspace(request.params.id, owner);
    if (!target) {
      return reply
        .code(404)
        .send({ error: "workspace_not_found", message: "Knowledge base not found.", requestId: request.id });
    }

    // Vectors live outside Postgres, so they have to go before the cascade.
    const documents = await listDocumentIds(target.id);
    const failures: string[] = [];
    for (const documentId of documents) {
      try {
        await deleteVectorsForDocument(documentId, target.id);
      } catch (error) {
        failures.push(documentId);
        request.log.warn({ err: error, documentId, workspaceId: target.id }, "Workspace vector cleanup failed");
      }
    }
    if (failures.length > 0) {
      return reply.code(503).send({
        error: "workspace_delete_failed",
        message: `${failures.length} 份文档的向量清理失败，知识库暂时没有删除，请稍后重试。`,
        requestId: request.id,
      });
    }

    const deleted = await deleteWorkspace(target.id, owner);
    if (!deleted) {
      return reply
        .code(404)
        .send({ error: "workspace_not_found", message: "Knowledge base not found.", requestId: request.id });
    }
    await ensureDefaultWorkspace(owner);
    return reply.code(204).send();
  });
}
