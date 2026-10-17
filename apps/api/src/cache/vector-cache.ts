import { createHash } from "node:crypto";
import { env } from "../config/env";
import { cacheKeys } from "./keys";
import { cacheGetVector, cacheSetVector } from "./redis";

/**
 * Embedding memoisation.
 *
 * The model is part of the key because vectors from two models are not
 * comparable: reusing one across a model switch would silently poison retrieval.
 * Hashing and the storage format stay here — callers deal in text and vectors.
 */
function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export async function readEmbedding(model: string, text: string): Promise<number[] | null> {
  if (!env.CACHE_ENABLED) return null;
  return cacheGetVector(cacheKeys.embedding(model, digest(text)));
}

export async function writeEmbedding(model: string, text: string, vector: number[]): Promise<void> {
  if (!env.CACHE_ENABLED) return;
  await cacheSetVector(cacheKeys.embedding(model, digest(text)), vector, env.EMBEDDING_CACHE_TTL_MS);
}
