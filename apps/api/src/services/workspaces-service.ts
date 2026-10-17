import type { Workspace } from "@rag/contracts";
import { invalidateWorkspaceList, listCacheKeys, readListCache, writeListCache } from "../cache/keys";
import { listDocumentIds } from "../db/documents";
import {
  createWorkspace,
  deleteWorkspace,
  ensureDefaultWorkspace,
  getWorkspace,
  listWorkspaces,
  updateWorkspace,
} from "../db/workspaces";
import { deleteVectorsForDocument } from "../rag/vector-store";
import type { ServiceContext } from "./context";
import { conflict, notFound, unavailable } from "./errors";
import { assertUuid } from "./ids";

/**
 * Knowledge bases: listing (cached), creation, renaming, and deletion — the last
 * one has to clear vectors outside Postgres before the cascade removes the rows.
 */

/** Always non-empty: an owner gets a default base created on first contact. */
export async function listOwnedWorkspaces(ctx: ServiceContext): Promise<{ workspaces: Workspace[] }> {
  const key = listCacheKeys.workspaces(ctx.owner);
  /**
   * Read the cache first. The default base is only created on a miss, when the
   * list is empty anyway — so there is nothing stale to drop. Invalidating on
   * every read (as before) deleted the key moments before reading it back, so
   * this cache could never register a hit.
   */
  const cached = await readListCache<{ workspaces: Workspace[] }>(key);
  if (cached && cached.workspaces.length > 0) return cached;

  await ensureDefaultWorkspace(ctx.owner);
  const payload = { workspaces: await listWorkspaces(ctx.owner) };
  await writeListCache(key, payload);
  return payload;
}

export async function addWorkspace(
  ctx: ServiceContext,
  input: { name: string; description?: string | undefined },
): Promise<{ workspace: Workspace }> {
  const existing = await listWorkspaces(ctx.owner);
  if (existing.some((workspace) => workspace.name === input.name)) {
    throw conflict("workspace_name_taken", `已经有一个叫「${input.name}」的知识库了，换一个名字吧。`);
  }
  const workspace = await createWorkspace(ctx.owner, input.name, input.description ?? "");
  await invalidateWorkspaceList(ctx.owner);
  return { workspace };
}

export async function editWorkspace(
  ctx: ServiceContext,
  id: string,
  patch: { name?: string; description?: string },
): Promise<{ workspace: Workspace }> {
  assertUuid(id, "invalid_workspace_id", "Workspace ID");
  const workspace = await updateWorkspace(id, ctx.owner, patch);
  if (!workspace) throw notFound("workspace_not_found", "Knowledge base not found.");
  await invalidateWorkspaceList(ctx.owner);
  return { workspace };
}

export async function removeWorkspace(ctx: ServiceContext, id: string): Promise<void> {
  assertUuid(id, "invalid_workspace_id", "Workspace ID");
  const target = await getWorkspace(id, ctx.owner);
  if (!target) throw notFound("workspace_not_found", "Knowledge base not found.");

  // Vectors live outside Postgres, so they have to go before the cascade.
  const documents = await listDocumentIds(target.id);
  const failures: string[] = [];
  for (const documentId of documents) {
    try {
      await deleteVectorsForDocument(documentId, target.id);
    } catch (error) {
      failures.push(documentId);
      ctx.logger.warn({ err: error, documentId, workspaceId: target.id }, "Workspace vector cleanup failed");
    }
  }
  if (failures.length > 0) {
    throw unavailable(
      "workspace_delete_failed",
      `${failures.length} 份文档的向量清理失败，知识库暂时没有删除，请稍后重试。`,
    );
  }

  const deleted = await deleteWorkspace(target.id, ctx.owner);
  if (!deleted) throw notFound("workspace_not_found", "Knowledge base not found.");
  await ensureDefaultWorkspace(ctx.owner);
}

/**
 * The knowledge base a request operates on: the one the client named, otherwise
 * the owner's default. Never fails — a missing base is created, so there is no
 * "pick something first" dead end.
 */
export async function resolveActiveWorkspace(ctx: ServiceContext): Promise<Workspace> {
  const requested = ctx.requestedWorkspaceId;
  if (requested) {
    const workspace = await getWorkspace(requested, ctx.owner);
    if (workspace) return workspace;
  }
  return ensureDefaultWorkspace(ctx.owner);
}

/** Resolve an explicitly requested knowledge base; null when absent or not owned. */
export async function resolveOwnedWorkspace(ctx: ServiceContext, id: string): Promise<Workspace | null> {
  return getWorkspace(id, ctx.owner);
}
