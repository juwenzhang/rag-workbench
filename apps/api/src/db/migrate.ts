import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { env } from "../config/env";
import { schema } from "./schema";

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
/**
 * Where `drizzle/` sits relative to this file depends on how the process was
 * started: `src/db/migrate.ts` (tsx in development) is two levels down, while the
 * bundled `dist/server.js` is one. Probing is cheaper than another build flag and
 * keeps `pnpm dev`, `pnpm start` and the container on the same code path.
 */
const migrationCandidates = [resolve(here, "../../drizzle"), resolve(here, "../drizzle"), resolve(here, "drizzle")];
export const migrationsFolder =
  migrationCandidates.find((candidate) => existsSync(candidate)) ?? migrationCandidates[0]!;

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
