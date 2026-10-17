/**
 * In-process cache counters.
 *
 * Cheap enough to keep per replica and good enough for a hit-rate gauge; a shared
 * counter would cost a Redis round-trip per lookup and measure nothing extra.
 * They live beside the cache but outside the client, so reading a metric does not
 * mean importing the Redis connection.
 */
export const cacheStats = { embeddingHits: 0, embeddingMisses: 0, answerHits: 0, answerMisses: 0 };
