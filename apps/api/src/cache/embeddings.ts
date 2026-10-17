import type { Embeddings } from "@langchain/core/embeddings";
import { Embeddings as BaseEmbeddings } from "@langchain/core/embeddings";
import { cacheStats } from "./stats";
import { readEmbedding, writeEmbedding } from "./vector-cache";

/**
 * Wraps any embedding model with cache-backed memoisation by implementing the
 * standard `Embeddings` contract — so callers (including the vector store) stay
 * unchanged and nothing downstream needs to know caching exists.
 *
 * Key layout, hashing and the storage format live in `vector-cache`; this class
 * only decides *when* to look up, and counts the outcomes.
 */
export class CachedEmbeddings extends BaseEmbeddings {
  constructor(
    private readonly underlying: Embeddings,
    private readonly model: string,
  ) {
    super({});
  }

  async embedQuery(text: string): Promise<number[]> {
    const cached = await readEmbedding(this.model, text);
    if (cached) {
      cacheStats.embeddingHits += 1;
      return cached;
    }
    cacheStats.embeddingMisses += 1;
    const vector = await this.underlying.embedQuery(text);
    await writeEmbedding(this.model, text, vector);
    return vector;
  }

  async embedDocuments(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    const results: (number[] | null)[] = await Promise.all(texts.map((text) => readEmbedding(this.model, text)));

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
        missingIndexes.map((textIndex, position) => writeEmbedding(this.model, texts[textIndex]!, computed[position]!)),
      );
      missingIndexes.forEach((textIndex, position) => {
        results[textIndex] = computed[position] ?? null;
      });
    }

    return results as number[][];
  }
}
