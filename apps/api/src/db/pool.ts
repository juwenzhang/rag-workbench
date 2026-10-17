import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { env } from "../config/env";
import { schema } from "./schema";

const { Pool } = pg;

/**
 * One pool per process, sized and bounded from configuration.
 *
 * `options` sends server-side settings on every new connection, which is the only
 * reliable way to make `statement_timeout` apply to pooled sessions — executing
 * `SET` after checkout would leak into unrelated queries once the connection is
 * reused.
 */
// Every setting needs its own -c; PGOPTIONS does not accept a bare list.
const runtimeSettings = [
  `-c statement_timeout=${env.DB_STATEMENT_TIMEOUT_MS}`,
  `-c idle_in_transaction_session_timeout=${env.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS}`,
  `-c lock_timeout=${env.DB_LOCK_TIMEOUT_MS}`,
].join(" ");

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: env.DB_POOL_MAX,
  idleTimeoutMillis: env.DB_IDLE_TIMEOUT_MS,
  connectionTimeoutMillis: env.DB_CONNECT_TIMEOUT_MS,
  options: runtimeSettings,
});

// node-postgres emits 'error' for idle client failures. Unhandled, it becomes an
// uncaught exception and takes the whole process down for an unrelated client.
pool.on("error", (error: Error) => {
  console.error(JSON.stringify({ event: "db.pool_error", error: error.message }));
});

/** Used by /api/health so saturation is visible before it becomes an outage. */
export function poolStats(): {
  total: number;
  idle: number;
  waiting: number;
  max: number;
  utilization: number;
} {
  return {
    total: pool.totalCount,
    idle: pool.idleCount,
    waiting: pool.waitingCount,
    max: env.DB_POOL_MAX,
    utilization: env.DB_POOL_MAX > 0 ? pool.totalCount / env.DB_POOL_MAX : 0,
  };
}

/**
 * Drizzle handle over the same pool. Prefer this for CRUD; fall back to
 * `db.execute(sql`...`)` for the queries that still need plain PostgreSQL
 * (CTEs, `FOR UPDATE SKIP LOCKED`, window functions).
 */
export const db = drizzle(pool, { schema });

/**
 * Liveness round-trip for the health probe. A query is the only honest test:
 * an idle pooled client can look healthy while the server has gone away.
 */
export async function pingDatabase(): Promise<void> {
  await pool.query("SELECT 1");
}
