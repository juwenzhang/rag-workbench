import { env } from "../config/env";
import { cacheKeys } from "./keys";
import { cacheIncr, cacheRedis } from "./redis";

/**
 * Generation of a knowledge base's searchable document set.
 *
 * It exists so that a change to the corpus can retire every cached answer for
 * that base without enumerating keys: the generation is part of the answer
 * digest, so old entries simply become unreachable and expire on their own TTL.
 * Bumped when a document becomes searchable or is deleted.
 */
export async function readWorkspaceGeneration(workspaceId: string): Promise<string | null> {
  if (!env.CACHE_ENABLED) return "0";
  try {
    return (await cacheRedis.get(cacheKeys.workspaceGeneration(workspaceId))) ?? "0";
  } catch {
    // Unknown generation means "do not trust cached answers for this base".
    return null;
  }
}

export async function bumpWorkspaceGeneration(workspaceId: string): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  await cacheIncr(cacheKeys.workspaceGeneration(workspaceId));
}
