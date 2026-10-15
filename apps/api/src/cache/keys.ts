import { createHash } from "node:crypto";
import { env } from "../config/env.js";
import { cacheDelete, cacheGetJson, cacheSetJson } from "./redis.js";

/**
 * List caches are keyed by owner, which means invalidation is an exact `DEL`
 * rather than a key-space scan. Anything that changes a counter shown in these
 * lists must invalidate them, or the sidebar will render stale numbers.
 */
export const listCacheKeys = {
  workspaces: (owner: string) => `rag:cache:list:workspaces:${owner}`,
  sessions: (owner: string) => `rag:cache:list:sessions:${owner}`,
};

export async function readListCache<T>(key: string): Promise<T | null> {
  if (!env.CACHE_ENABLED) return null;
  return cacheGetJson<T>(key);
}

export async function writeListCache(key: string, value: unknown): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  await cacheSetJson(key, value, env.LIST_CACHE_TTL_MS);
}

/**
 * Answer cache key. Everything that can change the answer must be part of the key:
 * provider/model, rerank mode, retrieval depth, the short-term window and the
 * long-term memory state, not just the question text.
 */
export function answerCacheKey(input: {
  workspaceId: string;
  provider: string;
  model?: string;
  question: string;
  history: string[];
  memory: string;
  rerankMode: string;
  topK: number;
  candidateK: number;
}): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

export async function readAnswerCache<T>(key: string): Promise<T | null> {
  if (!env.CACHE_ENABLED) return null;
  return cacheGetJson<T>(`rag:cache:answer:${key}`);
}

export async function writeAnswerCache(key: string, value: unknown): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  await cacheSetJson(`rag:cache:answer:${key}`, value, env.ANSWER_CACHE_TTL_MS);
}

export async function invalidateWorkspaceList(owner: string): Promise<void> {
  await cacheDelete(listCacheKeys.workspaces(owner));
}

export async function invalidateSessionList(owner: string): Promise<void> {
  await cacheDelete(listCacheKeys.sessions(owner));
}
