import { runMigrations } from "./migrate.js";

await runMigrations();
console.info("Database migrations are up to date.");
