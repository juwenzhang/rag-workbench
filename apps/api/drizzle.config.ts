import { defineConfig } from "drizzle-kit";

/**
 * `generate` diffs against ./drizzle; `migrate` is run at process start under an
 * advisory lock (see src/db/migrate.ts), never from a build step.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  strict: true,
  verbose: true,
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "postgres://rag:rag_dev_password@localhost:5432/rag_workbench",
  },
});
