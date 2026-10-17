import type { ChatSession } from "@rag/contracts";
import { env } from "../config/env";
import { cacheKeys } from "./keys";
import { cacheGetJson, cacheIncr, cacheRedis, cacheSetJson } from "./redis";

/**
 * Cached sidebar payload for one owner *and* one knowledge base.
 *
 * One entry per base means invalidation cannot delete a key it does not know
 * about, so entries carry a generation number instead: bumping it retires every
 * variant for that owner in a single command.
 */
export interface SessionListPayload {
  sessions: ChatSession[];
}

/**
 * Current generation for this owner, or "0" when unset. A Redis failure also
 * degrades to "0": the worst case is a stale list until the TTL expires, which is
 * better than failing the request.
 */
async function readGeneration(owner: string): Promise<string> {
  if (!env.CACHE_ENABLED) return "0";
  try {
    return (await cacheRedis.get(cacheKeys.sessionListGeneration(owner))) ?? "0";
  } catch {
    return "0";
  }
}

export async function readSessionList(owner: string, workspaceId: string | null): Promise<SessionListPayload | null> {
  if (!env.CACHE_ENABLED) return null;
  const generation = await readGeneration(owner);
  return cacheGetJson<SessionListPayload>(cacheKeys.sessionList(owner, workspaceId, generation));
}

export async function writeSessionList(
  owner: string,
  workspaceId: string | null,
  payload: SessionListPayload,
): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  const generation = await readGeneration(owner);
  await cacheSetJson(cacheKeys.sessionList(owner, workspaceId, generation), payload, env.LIST_CACHE_TTL_MS);
}

/** Retire every cached session list for this owner, whatever the base. */
export async function invalidateSessionList(owner: string): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  await cacheIncr(cacheKeys.sessionListGeneration(owner));
}
