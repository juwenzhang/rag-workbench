import type { ConnectionOptions } from "bullmq";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { env } from "../config/env.js";

export const INDEX_QUEUE_NAME = "document-index";

/** A queued index job carries only routing information; text stays in Postgres. */
export interface IndexJobData {
  documentId: string;
  workspaceId: string;
}

/**
 * BullMQ blocks indefinitely waiting for jobs, which breaks the default retry
 * cap that ioredis applies to ordinary commands.
 */
export const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });

function connection(): ConnectionOptions {
  return redis as unknown as ConnectionOptions;
}

/**
 * Postgres remains the source of truth for *what* exists and its current state;
 * Redis only decides *when* it gets worked on. That split is what lets a worker
 * restart without losing work: jobs survive in Redis, rows survive in Postgres.
 */
export const indexQueue = new Queue<IndexJobData>(INDEX_QUEUE_NAME, {
  connection: connection(),
  defaultJobOptions: {
    attempts: env.INDEX_ATTEMPTS,
    backoff: { type: "exponential", delay: env.INDEX_BACKOFF_MS },
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 1000 },
  },
});

/** `documentId` as job id means double-submitting one document cannot double-index it. */
export async function enqueueIndexJob(payload: IndexJobData, options: { replace?: boolean } = {}): Promise<void> {
  if (options.replace) await indexQueue.remove(payload.documentId).catch(() => undefined);
  await indexQueue.add("index", payload, { jobId: payload.documentId });
}

export async function cancelIndexJob(documentId: string): Promise<void> {
  await indexQueue.remove(documentId).catch(() => undefined);
}

/**
 * True while the broker still owns this document's job.
 *
 * Checked per id rather than with a paginated sweep: `getJobs` would otherwise
 * cap the answer at N rows, and every row beyond it looks like an orphan.
 */
export async function isJobOwning(documentId: string): Promise<boolean> {
  try {
    const job = await indexQueue.getJob(documentId);
    if (!job) return false;
    const state = await job.getState();
    return state === "active" || state === "waiting" || state === "delayed";
  } catch {
    // Assume somebody owns it: acting on unknown state risks cancelling live work.
    return true;
  }
}

const SWEEP_LOCK_KEY = "rag:lock:index-sweeper";

/**
 * Only one replica may sweep. Without this, two workers could look at the same
 * idle row, decide nobody owns it, and cancel each other's freshly queued job.
 */
export function createSweepLock(owner: string, ttlMs = 30_000) {
  // Compare-and-delete: never release a lease somebody else has since taken.
  const releaseScript = `
    if redis.call("get", KEYS[1]) == ARGV[1] then
      return redis.call("del", KEYS[1])
    end
    return 0
  `;

  return {
    async acquire(): Promise<boolean> {
      try {
        const result = await redis.set(SWEEP_LOCK_KEY, owner, "PX", ttlMs, "NX");
        return result === "OK";
      } catch {
        return false;
      }
    },
    async release(): Promise<void> {
      await redis.eval(releaseScript, 1, SWEEP_LOCK_KEY, owner).catch(() => undefined);
    },
  };
}

/** Health + observability: reachability and how much work is waiting. */
export async function queueHealth(): Promise<{ ok: boolean; counts: Record<string, number> }> {
  try {
    await redis.ping();
    const counts = await indexQueue.getJobCounts("waiting", "active", "delayed", "failed");
    return { ok: true, counts: counts as Record<string, number> };
  } catch {
    return { ok: false, counts: {} };
  }
}

export async function closeIndexQueue(): Promise<void> {
  await indexQueue.close();
  await redis.quit().catch(() => undefined);
}
