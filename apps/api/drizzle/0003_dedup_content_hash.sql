ALTER TABLE "documents" ADD COLUMN "content_hash" text;--> statement-breakpoint
CREATE INDEX "documents_workspace_content_hash_idx" ON "documents" USING btree ("workspace_id","content_hash");--> statement-breakpoint
-- Race guard: two identical uploads arriving together must not both insert.
-- Partial on purpose, so a failed document can still be re-uploaded under the
-- same hash (its row stays out of the index once it is no longer live).
CREATE UNIQUE INDEX "documents_workspace_hash_live_idx" ON "documents" USING btree ("workspace_id","content_hash") WHERE "content_hash" IS NOT NULL AND "status" IN ('queued', 'indexing', 'ready');