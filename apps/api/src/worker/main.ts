import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { ConnectionOptions } from "bullmq";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { env } from "../config/env.js";
import { runMigrations } from "../db/migrate.js";
import { pool } from "../db/pool.js";
import { metricsContentType, renderMetrics } from "../observability/metrics.js";
import { createSweepLock, enqueueIndexJob, INDEX_QUEUE_NAME, type IndexJobData, isJobOwning } from "../queue/index.js";
import { beginIndexJob, indexDocument, listQueuedDocuments, requeueStaleIndexing } from "../rag/indexing.js";
import { getVectorStore } from "../rag/vector-store.js";

function log(event: string, fields: Record<string, unknown> = {}): void {
  console.info(JSON.stringify({ event, ...fields }));
}

function logError(event: string, error: unknown, fields: Record<string, unknown> = {}): void {
  console.error(JSON.stringify({ event, error: error instanceof Error ? error.message : String(error), ...fields }));
}

const WORKER_ID = randomUUID();
const sweepLock = createSweepLock(WORKER_ID);

/**
 * Rows can be left behind with no job attached — a handler died before the row
 * reached a terminal state, or an old deployment crashed mid-index.
 *
 * Guarded twice, which is what makes running several replicas safe: only the
 * lease holder sweeps, and it re-checks broker ownership per row before acting.
 */
async function recoverOrphanedWork(idleMinutes = 10): Promise<void> {
  if (!(await sweepLock.acquire())) return;
  try {
    const stale = await requeueStaleIndexing(idleMinutes);
    const queued = await listQueuedDocuments();
    let recovered = 0;
    for (const row of [...stale, ...queued]) {
      if (await isJobOwning(row.id)) continue;
      await enqueueIndexJob({ documentId: row.id, workspaceId: row.workspaceId }, { replace: true });
      recovered += 1;
    }
    if (recovered > 0) {
      log("index-worker.recovered", { count: recovered, stale: stale.length, queued: queued.length, idleMinutes });
    }
  } finally {
    await sweepLock.release();
  }
}

async function main(): Promise<void> {
  await runMigrations();
  // Fail fast if embeddings or the vector store are unreachable, instead of
  // burning through every retry of every queued job.
  await getVectorStore();
  await recoverOrphanedWork();

  const connection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
  }) as unknown as ConnectionOptions;

  const worker = new Worker<IndexJobData>(
    INDEX_QUEUE_NAME,
    async (job) => {
      // A row that moved on already (deleted, re-queued, manual retry) is simply skipped.
      const claimed = await beginIndexJob(job.data.documentId);
      if (!claimed) {
        log("index-worker.job_skipped", { jobId: job.id, documentId: job.data.documentId, attempt: job.attemptsMade });
        return;
      }
      log("index-worker.job_started", {
        jobId: job.id,
        documentId: claimed.id,
        filename: claimed.filename,
        attempt: job.attemptsMade + 1,
      });
      await indexDocument(claimed);
    },
    {
      connection,
      concurrency: env.INDEX_CONCURRENCY,
      // Shared across every replica, so adding workers raises throughput only
      // within this budget — never beyond what Ollama/Qdrant can absorb.
      limiter: { max: env.INDEX_RATE_MAX, duration: env.INDEX_RATE_DURATION_MS },
    },
  );

  worker.on("completed", (job) =>
    log("index-worker.job_completed", { jobId: job.id, documentId: job.data.documentId }),
  );
  worker.on("failed", (job, error) =>
    logError("index-worker.job_failed", error, {
      jobId: job?.id,
      documentId: job?.data.documentId,
      attemptsMade: job?.attemptsMade,
    }),
  );
  // BullMQ re-runs jobs whose handler process vanished; worth seeing in logs.
  worker.on("stalled", (jobId) => log("index-worker.job_stalled", { jobId }));

  // The worker owns the indexing metrics, so it needs a scrape target of its own
  // even though it serves no application traffic.
  const metricsServer = createServer(async (request, response) => {
    if (request.url === "/metrics") {
      response.setHeader("Content-Type", metricsContentType);
      response.end(await renderMetrics());
      return;
    }
    response.statusCode = 404;
    response.end();
  });
  metricsServer.listen(env.WORKER_METRICS_PORT, "0.0.0.0");

  log("index-worker.started", {
    embeddingModel: env.OLLAMA_EMBEDDING_MODEL,
    concurrency: env.INDEX_CONCURRENCY,
    attempts: env.INDEX_ATTEMPTS,
  });

  // Safety net for work the broker no longer tracks. Rows that are genuinely being
  // processed keep refreshing `updated_at`, so they never qualify.
  const sweep = setInterval(() => {
    void recoverOrphanedWork(3).catch((error: unknown) => logError("index-worker.sweep_failed", error));
  }, 60_000);
  sweep.unref();

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log("index-worker.stopping", { signal });
    void (async () => {
      clearInterval(sweep);
      // `worker.close()` waits for the jobs in flight, so nothing is cut mid-write.
      await worker.close();
      await closeConnection(connection);
      await pool.end();
      process.exit(0);
    })().catch((error: unknown) => {
      logError("index-worker.shutdown_failed", error);
      process.exit(1);
    });
  };

  process.once("SIGINT", () => stop("SIGINT"));
  process.once("SIGTERM", () => stop("SIGTERM"));
}

async function closeConnection(connection: ConnectionOptions): Promise<void> {
  await (connection as unknown as Redis).quit().catch(() => undefined);
}

main().catch((error: unknown) => {
  logError("index-worker.startup_failed", error);
  process.exit(1);
});
