import { cacheStats } from "../cache/stats";
import { env } from "../config/env";
import { pingDatabase, poolStats } from "../db/pool";
import { queueHealth } from "../queue/index";
import { qdrant } from "../rag/vector-store";

/**
 * Dependency probe for the health endpoint.
 *
 * Kept out of the server bootstrap so the rule for "is this deployment healthy"
 * is testable on its own: every dependency must answer, and the connection pool
 * must not be half-queued.
 */

export type DependencyStatus = "ok" | "error";

export interface HealthReport {
  status: "ok" | "degraded";
  services: Record<string, DependencyStatus>;
  pool: ReturnType<typeof poolStats>;
  queue: Record<string, number>;
  cache: Record<string, number>;
}

export async function probeHealth(input: { headerKeyProvided: boolean }): Promise<HealthReport> {
  const hasKey = input.headerKeyProvided || Boolean(env.DEEPSEEK_API_KEY);
  const services: Record<string, DependencyStatus> = {
    postgres: "error",
    qdrant: "error",
    ollama: "error",
    deepseek_config: hasKey ? "ok" : "error",
  };

  const stats = poolStats();
  try {
    await pingDatabase();
    services.postgres = "ok";
  } catch {
    /* health output records degradation */
  }
  try {
    await qdrant.getCollections();
    services.qdrant = "ok";
  } catch {
    /* health output records degradation */
  }
  try {
    const response = await fetch(`${env.OLLAMA_BASE_URL.replace(/\/$/, "")}/api/tags`, {
      signal: AbortSignal.timeout(1500),
    });
    if (response.ok) services.ollama = "ok";
  } catch {
    /* health output records degradation */
  }

  const queue = await queueHealth();
  services.index_queue = queue.ok ? "ok" : "error";

  // Half the pool queueing for a connection means we are at capacity: report it
  // so orchestrators can shed load rather than timing clients out silently.
  const saturated = stats.waiting > 0 && stats.waiting >= stats.max / 2;
  const dependenciesHealthy = Object.values(services).every((status) => status === "ok");

  return {
    status: dependenciesHealthy && !saturated ? "ok" : "degraded",
    services,
    pool: stats,
    queue: queue.counts,
    // Hit rate is the only honest way to tell whether caching actually pays off.
    cache: { ...cacheStats },
  };
}
