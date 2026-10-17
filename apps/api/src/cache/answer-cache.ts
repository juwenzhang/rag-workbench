import { createHash } from "node:crypto";
import { env } from "../config/env";
import { cacheKeys } from "./keys";
import { cacheGetJson, cacheRedis, cacheSetJson } from "./redis";

/**
 * Generated answers, plus the stampede guard that stops two identical questions
 * from being paid for twice.
 *
 * Callers hand over *what makes an answer unique*; the digest, the key, the TTL
 * and the lock mechanics stay in here. Nothing outside this file knows that an
 * answer key is a SHA-256 hex string.
 */

/** Everything that can change the answer to a question. */
export interface AnswerIdentity {
  workspaceId: string;
  provider: string;
  model: string;
  /**
   * Retrieval runs against one vector space, so the same question under another
   * embedding model is a different question. The generation counter only tracks
   * the document *set*, which a model change does not touch.
   */
  embeddingModel: string;
  question: string;
  /** Short-term window, in `role:content` form. */
  history: string[];
  memory: string;
  /** Durable facts are part of the prompt, so they are part of the identity. */
  facts: string[];
  rerankMode: string;
  topK: number;
  candidateK: number;
  /** Searchable-set generation of the knowledge base. */
  generation: string;
}

/**
 * A fixed tuple, not the object itself: `JSON.stringify` preserves insertion
 * order, so hashing an object would make the digest depend on the order the call
 * site happens to write its fields in.
 */
function digest(identity: AnswerIdentity): string {
  const material = JSON.stringify([
    identity.workspaceId,
    identity.provider,
    identity.model,
    identity.embeddingModel,
    identity.question,
    identity.history,
    identity.memory,
    identity.facts,
    identity.rerankMode,
    identity.topK,
    identity.candidateK,
    identity.generation,
  ]);
  return createHash("sha256").update(material).digest("hex");
}

export async function readAnswer<T>(identity: AnswerIdentity): Promise<T | null> {
  if (!env.CACHE_ENABLED) return null;
  return cacheGetJson<T>(cacheKeys.answer(digest(identity)));
}

export async function writeAnswer(identity: AnswerIdentity, value: unknown): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  await cacheSetJson(cacheKeys.answer(digest(identity)), value, env.ANSWER_CACHE_TTL_MS);
}

/**
 * Cache-stampede guard. Returns true when this request may generate; false means
 * a peer is already producing this exact answer. A Redis failure also returns
 * true: degrading to "no protection" is better than blocking the request.
 */
export async function acquireAnswerLock(identity: AnswerIdentity, ttlMs: number): Promise<boolean> {
  if (!env.CACHE_ENABLED) return true;
  try {
    const result = await cacheRedis.set(cacheKeys.answerLock(digest(identity)), "1", "PX", ttlMs, "NX");
    return result === "OK";
  } catch {
    return true;
  }
}

export async function releaseAnswerLock(identity: AnswerIdentity): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  try {
    await cacheRedis.del(cacheKeys.answerLock(digest(identity)));
  } catch {
    /* nothing to release */
  }
}

/** Waits briefly for a peer's freshly written answer instead of regenerating it. */
export async function awaitAnswer<T>(identity: AnswerIdentity, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const cached = await readAnswer<T>(identity);
    if (cached) return cached;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return null;
}
