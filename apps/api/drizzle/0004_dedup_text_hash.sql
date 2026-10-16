ALTER TABLE "documents" ADD COLUMN "text_hash" text;--> statement-breakpoint
-- Backfill from the parsed text already stored, so documents uploaded before
-- hashing existed are still recognised by later uploads of the same content.
UPDATE "documents" AS d
SET "text_hash" = encode(sha256(c."content"::bytea), 'hex')
FROM "document_contents" AS c
WHERE c."document_id" = d."id" AND d."text_hash" IS NULL;--> statement-breakpoint
CREATE INDEX "documents_workspace_text_hash_idx" ON "documents" USING btree ("workspace_id","text_hash");