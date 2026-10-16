import { Redis } from "ioredis";
import { env } from "../config/env.js";

/**
 * Separate connection from the queue client: cache traffic must never wait
 * behind a blocking BullMQ command, and vice versa.
 */
export const cacheRedis = new Redis(env.CACHE_REDIS_URL ?? env.REDIS_URL, { maxRetriesPerRequest: 2 });

cacheRedis.on("error", (error: Error) => {
  console.error(JSON.stringify({ event: "cache.redis_error", error: error.message }));
});

/** Cache failures must degrade to "no cache", never to "request failed". */
function describeFailure(operation: string, error: unknown): void {
  console.warn(
    JSON.stringify({
      event: "cache.operation_failed",
      operation,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}

export async function cacheGetJson<T>(key: string): Promise<T | null> {
  try {
    const raw = await cacheRedis.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch (error) {
    describeFailure("get_json", error);
    return null;
  }
}

export async function cacheSetJson(key: string, value: unknown, ttlMs: number): Promise<void> {
  try {
    await cacheRedis.set(key, JSON.stringify(value), "PX", ttlMs);
  } catch (error) {
    describeFailure("set_json", error);
  }
}

/**
 * Vectors are stored as raw float32 rather than JSON arrays: a 1024-dimension
 * embedding costs ~4 KB instead of ~25 KB, which is what makes caching them
 * worthwhile at all.
 */
export async function cacheGetVector(key: string): Promise<number[] | null> {
  try {
    const raw = await cacheRedis.getBuffer(key);
    if (!raw) return null;
    const bytes = new Uint8Array(raw);
    if (bytes.byteLength % 4 !== 0) return null;
    return Array.from(new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4));
  } catch (error) {
    describeFailure("get_vector", error);
    return null;
  }
}

export async function cacheSetVector(key: string, vector: number[], ttlMs: number): Promise<void> {
  try {
    await cacheRedis.set(key, Buffer.from(new Float32Array(vector).buffer), "PX", ttlMs);
  } catch (error) {
    describeFailure("set_vector", error);
  }
}

/** Monotonic counter used to retire a whole key namespace in one command. */
export async function cacheIncr(key: string): Promise<void> {
  try {
    await cacheRedis.incr(key);
  } catch (error) {
    describeFailure("incr", error);
  }
}

export async function cacheDelete(...keys: string[]): Promise<void> {
  try {
    if (keys.length > 0) await cacheRedis.del(...keys);
  } catch (error) {
    describeFailure("delete", error);
  }
}

/** Mutable counters for hit-rate reporting; cheap enough to keep in process. */
export const cacheStats = { embeddingHits: 0, embeddingMisses: 0, answerHits: 0, answerMisses: 0 };

export async function closeCache(): Promise<void> {
  await cacheRedis.quit().catch(() => undefined);
}
