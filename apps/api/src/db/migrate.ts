import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { env } from "../config/env.js";
import { schema } from "./schema.js";

/**
 * Migrations are applied at process start so local development stays
 * frictionless, but the API and the worker start concurrently — so the whole
 * thing runs under a PostgreSQL advisory lock. The first process to arrive
 * migrates; the follower waits, then finds nothing to apply.
 *
 * A dedicated Client (not the shared pool) is required: `pg_advisory_lock` is
 * session-scoped and would otherwise be held by an arbitrary pooled connection.
 */

// Arbitrary but stable: any hard-coded bigint is fine as long as it never changes.
const MIGRATION_LOCK_KEY = 7_261_009_915;

const here = dirname(fileURLToPath(import.meta.url));
// src/db -> apps/api/drizzle and dist/db -> apps/api/drizzle resolve identically.
export const migrationsFolder = resolve(here, "../../drizzle");

export async function runMigrations(): Promise<void> {
  if (!existsSync(migrationsFolder)) {
    throw new Error(
      `Migration folder '${migrationsFolder}' is missing. The drizzle/ directory must ship with the build.`,
    );
  }

  const client = new pg.Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    await migrate(drizzle(client, { schema }), { migrationsFolder });
  } finally {
    // Unlocking best-effort: failing to release would poison every future start.
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}
