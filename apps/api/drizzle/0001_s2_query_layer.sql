-- S2: stop making everyday queries scan the whole table.
CREATE TABLE IF NOT EXISTS "document_contents" (
	"document_id" uuid PRIMARY KEY NOT NULL,
	"content" text NOT NULL
);
--> statement-breakpoint
-- Move existing extracted text across before the source column goes away.
INSERT INTO "document_contents" ("document_id", "content")
SELECT "id", "content" FROM "documents"
ON CONFLICT ("document_id") DO NOTHING;
--> statement-breakpoint
DO $$
BEGIN
  ALTER TABLE "document_contents" ADD CONSTRAINT "document_contents_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
-- Keeps the sidebar's top-N ordering on the index instead of sorting aggregates.
CREATE INDEX IF NOT EXISTS "chat_sessions_owner_updated_idx" ON "chat_sessions" USING btree ("owner","updated_at" desc);
--> statement-breakpoint
ALTER TABLE "documents" DROP COLUMN IF EXISTS "content";
--> statement-breakpoint
-- The index worker only ever looks for queued rows; this keeps that scan tiny
-- even after thousands of ready documents have accumulated.
CREATE INDEX IF NOT EXISTS "documents_queue_scan_idx" ON "documents" USING btree ("created_at") WHERE "status" IN ('queued', 'indexing');
