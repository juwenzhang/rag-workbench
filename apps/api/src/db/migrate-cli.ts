import { runMigrations } from "./migrate";

await runMigrations();
console.info("Database migrations are up to date.");
