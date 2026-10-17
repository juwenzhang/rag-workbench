import { createHash } from "node:crypto";
import { env } from "../config/env";
import { cacheDelete, cacheGetJson, cacheIncr, cacheRedis, cacheSetJson } from "./redis";

/**
 * List caches are keyed by owner, which means invalidation is an exact `DEL`
 * rather than a key-space scan. Anything that changes a counter shown in these
 * lists must invalidate them, or the sidebar will render stale numbers.
 *
 * The session list is additionally scoped by knowledge base, so it carries a
 * generation number: adding or moving one conversation must retire every
 * per-base variant without knowing which ones exist.
 */
export const listCacheKeys = {
  workspaces: (owner: string) => `rag:cache:list:workspaces:${owner}`,
  sessions: (owner: string, workspaceId: string | null, rev: string) =>
    `rag:cache:list:sessions:${owner}:${workspaceId ?? "all"}:${rev}`,
};

const sessionListRevKey = (owner: string) => `rag:cache:sessrev:${owner}`;

/**
 * Generation of this owner's session lists. Falls back to "0" when Redis is
 * unreachable: a cache miss costs one query, which is the safe direction.
 */
export async function readSessionListRev(owner: string): Promise<string> {
  if (!env.CACHE_ENABLED) return "0";
  try {
    return (await cacheRedis.get(sessionListRevKey(owner))) ?? "0";
  } catch {
    return "0";
  }
}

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
/**
 * Generation counter for one knowledge base, bumped whenever its searchable
 * document set changes (a document becomes ready, or one is deleted).
 *
 * Answer keys include it, so bumping retires every cached answer for that base
 * at once — no key scanning, no bulk delete. Answers built from the previous
 * document set simply become unreachable and expire on their own TTL.
 */
const workspaceRevKey = (workspaceId: string) => `rag:cache:wsrev:${workspaceId}`;

/**
 * Returns "0" when unset. Returns null only when Redis itself is unreachable,
 * which the caller must treat as "do not use the cache at all": without a
 * trustworthy generation the freshness of a cached answer cannot be known.
 */
export async function readWorkspaceRev(workspaceId: string): Promise<string | null> {
  if (!env.CACHE_ENABLED) return "0";
  try {
    return (await cacheRedis.get(workspaceRevKey(workspaceId))) ?? "0";
  } catch {
    return null;
  }
}

export async function bumpWorkspaceRev(workspaceId: string): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  await cacheIncr(workspaceRevKey(workspaceId));
}

export function answerCacheKey(input: {
  workspaceId: string;
  provider: string;
  model?: string;
  /**
   * Retrieval runs against one embedding space, so the same question under a
   * different embedding model is a different question with a different answer.
   * The `rev` counter only tracks the document *set*, which a model change does
   * not touch.
   */
  embeddingModel: string;
  question: string;
  history: string[];
  memory: string;
  /** Durable facts are part of the prompt, so they must be part of the key too. */
  facts: string[];
  rerankMode: string;
  topK: number;
  candidateK: number;
  /** Document-set generation; changes here mean the old answer is no longer valid. */
  rev: string;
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

const answerLockKey = (key: string) => `rag:cache:lock:${key}`;

/**
 * Cache-stampede guard. Returns true when this request may generate; false means
 * a peer is already producing this exact answer. A Redis failure also returns
 * true: degrading to "no protection" is better than blocking the request.
 */
export async function acquireAnswerLock(key: string, ttlMs: number): Promise<boolean> {
  if (!env.CACHE_ENABLED) return true;
  try {
    const result = await cacheRedis.set(answerLockKey(key), "1", "PX", ttlMs, "NX");
    return result === "OK";
  } catch {
    return true;
  }
}

export async function releaseAnswerLock(key: string): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  try {
    await cacheRedis.del(answerLockKey(key));
  } catch {
    /* nothing to release */
  }
}

/** Waits briefly for a peer's freshly written answer instead of regenerating it. */
export async function awaitCachedAnswer<T>(key: string, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const cached = await readAnswerCache<T>(key);
    if (cached) return cached;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}

export async function invalidateWorkspaceList(owner: string): Promise<void> {
  await cacheDelete(listCacheKeys.workspaces(owner));
}

/**
 * Retire every cached session list for this owner in one command — the list has
 * one entry per knowledge base, and scanning for them would be neither atomic
 * nor cheap.
 */
export async function invalidateSessionList(owner: string): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  await cacheIncr(sessionListRevKey(owner));
}
