import { createHash } from "node:crypto";
import type { Embeddings } from "@langchain/core/embeddings";
import { Embeddings as BaseEmbeddings } from "@langchain/core/embeddings";
import { cacheGetVector, cacheSetVector, cacheStats } from "./redis.js";

/**
 * Wraps any embedding model with Redis-backed memoisation by implementing the
 * standard `Embeddings` contract — so callers (including the vector store) stay
 * unchanged and nothing downstream needs to know caching exists.
 *
 * The namespace carries the model identity: switching embedding models must not
 * silently reuse vectors from a different vector space.
 */
export class CachedEmbeddings extends BaseEmbeddings {
  constructor(
    private readonly underlying: Embeddings,
    private readonly namespace: string,
    private readonly ttlMs: number,
  ) {
    super({});
  }

  private key(text: string): string {
    return `rag:emb:${this.namespace}:${createHash("sha256").update(text).digest("hex")}`;
  }

  async embedQuery(text: string): Promise<number[]> {
    const key = this.key(text);
    const cached = await cacheGetVector(key);
    if (cached) {
      cacheStats.embeddingHits += 1;
      return cached;
    }
    cacheStats.embeddingMisses += 1;
    const vector = await this.underlying.embedQuery(text);
    await cacheSetVector(key, vector, this.ttlMs);
    return vector;
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    const keys = texts.map((text) => this.key(text));
    const results: (number[] | null)[] = await Promise.all(keys.map((key) => cacheGetVector(key)));

    const missingIndexes: number[] = [];
    results.forEach((value, index) => {
      if (value === null) missingIndexes.push(index);
    });

    cacheStats.embeddingHits += texts.length - missingIndexes.length;
    cacheStats.embeddingMisses += missingIndexes.length;

    if (missingIndexes.length > 0) {
      const missingTexts = missingIndexes.map((index) => texts[index]!);
      const computed = await this.underlying.embedDocuments(missingTexts);
      await Promise.all(
        missingIndexes.map((textIndex, position) => cacheSetVector(keys[textIndex]!, computed[position]!, this.ttlMs)),
      );
      missingIndexes.forEach((textIndex, position) => {
        results[textIndex] = computed[position] ?? null;
      });
    }

    return results as number[][];
  }
}
