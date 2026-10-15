import client from "prom-client";
import { cacheStats } from "../cache/redis.js";
import { env } from "../config/env.js";
import { pool } from "../db/pool.js";
import { indexQueue } from "../queue/index.js";

/**
 * Default metrics (event loop lag, GC pauses, memory) are the two signals that
 * matter most for a Node service and the two nobody remembers to add.
 */
export const register = new client.Registry();
client.collectDefaultMetrics({ register });
register.setDefaultLabels({ app: "rag-workbench", env: env.NODE_ENV });

const buckets = [50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000];

export const chatDuration = new client.Histogram({
  name: "rag_chat_duration_ms",
  help: "End-to-end latency of /api/chat",
  labelNames: ["status"] as const,
  buckets,
  registers: [register],
});

export const chatStepDuration = new client.Histogram({
  name: "rag_chat_step_duration_ms",
  help: "Latency of one pipeline stage inside /api/chat",
  labelNames: ["step", "status"] as const,
  buckets,
  registers: [register],
});

export const chatTotal = new client.Counter({
  name: "rag_chat_total",
  help: "Chat turns handled",
  labelNames: ["status", "cache"] as const,
  registers: [register],
});

export const retrievalSources = new client.Histogram({
  name: "rag_retrieval_sources",
  help: "Chunks cited in an answer",
  buckets: [0, 1, 2, 3, 5, 8, 12],
  registers: [register],
});

export const indexJobDuration = new client.Histogram({
  name: "rag_index_job_duration_ms",
  help: "Time to index one document",
  labelNames: ["result"] as const,
  buckets: [500, 1000, 3000, 10000, 30000, 120000, 300000],
  registers: [register],
});

export const indexJobsTotal = new client.Counter({
  name: "rag_index_jobs_total",
  help: "Indexing attempts",
  labelNames: ["result"] as const,
  registers: [register],
});

/** Gauges are refreshed at scrape time: no point updating them per request. */
const queueDepth = new client.Gauge({
  name: "rag_queue_depth",
  help: "Jobs the broker is holding",
  labelNames: ["state"] as const,
  registers: [register],
});

const poolUtilization = new client.Gauge({
  name: "rag_db_pool_utilization",
  help: "Share of the connection pool in use",
  registers: [register],
});

const cacheHitRatio = new client.Gauge({
  name: "rag_cache_hit_ratio",
  help: "Cache hit ratio since process start",
  labelNames: ["layer"] as const,
  registers: [register],
});

async function refreshGauges(): Promise<void> {
  try {
    const counts = await indexQueue.getJobCounts("waiting", "active", "delayed", "failed");
    for (const [state, value] of Object.entries(counts)) queueDepth.set({ state }, value ?? 0);
  } catch {
    /* broker unreachable: leave the last known values in place */
  }

  poolUtilization.set(env.DB_POOL_MAX > 0 ? pool.totalCount / env.DB_POOL_MAX : 0);

  const embeddingTotal = cacheStats.embeddingHits + cacheStats.embeddingMisses;
  cacheHitRatio.set({ layer: "embedding" }, embeddingTotal > 0 ? cacheStats.embeddingHits / embeddingTotal : 0);
  const answerTotal = cacheStats.answerHits + cacheStats.answerMisses;
  cacheHitRatio.set({ layer: "answer" }, answerTotal > 0 ? cacheStats.answerHits / answerTotal : 0);
}

export async function renderMetrics(): Promise<string> {
  await refreshGauges();
  return register.metrics();
}

export const metricsContentType = register.contentType;
