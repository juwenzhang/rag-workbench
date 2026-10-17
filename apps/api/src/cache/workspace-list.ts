import type { Workspace } from "@rag/contracts";
import { env } from "../config/env";
import { cacheKeys } from "./keys";
import { cacheDelete, cacheGetJson, cacheSetJson } from "./redis";

/**
 * Cached sidebar payload for an owner's knowledge bases.
 *
 * The caller gets a list, not a key: it does not need to know the TTL, the
 * prefix, or how invalidation is implemented.
 */
export interface WorkspaceListPayload {
  workspaces: Workspace[];
}

export async function readWorkspaceList(owner: string): Promise<WorkspaceListPayload | null> {
  if (!env.CACHE_ENABLED) return null;
  return cacheGetJson<WorkspaceListPayload>(cacheKeys.workspaceList(owner));
}

export async function writeWorkspaceList(owner: string, payload: WorkspaceListPayload): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  await cacheSetJson(cacheKeys.workspaceList(owner), payload, env.LIST_CACHE_TTL_MS);
}

export async function invalidateWorkspaceList(owner: string): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  await cacheDelete(cacheKeys.workspaceList(owner));
}
