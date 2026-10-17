import { randomUUID } from "node:crypto";
import { bumpWorkspaceGeneration } from "../cache/workspace-generation";
import { env } from "../config/env";
import { updateIndexStage } from "../db/documents";
import { db, pool } from "../db/pool";
import { documentContents, documents } from "../db/schema";
import { chunkDocument } from "./chunking";
import { currentEmbeddingDim, deleteVectorsForDocument, EMBEDDING_MODEL_ID, getVectorStore } from "./vector-store";

export interface IndexJob {
  id: string;
  workspace_id: string;
  filename: string;
  media_type: string;
  byte_size: string | number;
  content: string;
  attempt_count: number;
  created_at: Date;
}

/**
 * Claim one specific document. BullMQ decides *when* a document is worked on and
 * guarantees a single handler, so unlike the old poller this needs no
 * `SKIP LOCKED` sweep — it just takes the row if it is still `queued`.
 */
export async function beginIndexJob(documentId: string): Promise<IndexJob | null> {
  // The row is claimed from either state: a job reclaimed by BullMQ after its
  // worker was killed finds the row still 'indexing' and must be allowed back in.
  const result = await pool.query<IndexJob>(
    `
    WITH claimed AS (
      UPDATE documents AS d
      SET status = 'indexing', index_stage = 'chunking', index_stage_at = NOW(), chunk_total = 0, chunk_done = 0,
          attempt_count = attempt_count + 1, updated_at = NOW(), error_message = NULL
      WHERE d.id = $1 AND d.status IN ('queued', 'indexing')
      RETURNING d.id, d.workspace_id, d.filename, d.media_type, d.byte_size, d.attempt_count, d.created_at
    )
    SELECT claimed.*, c.content
    FROM claimed
    JOIN document_contents c ON c.document_id = claimed.id;
  `,
    [documentId],
  );
  return result.rows[0] ?? null;
}

/**
 * Documents left `queued` before this process adopted scheduling — a crash
 * between insert and enqueue, or rows from an older deployment.
 */
export async function listQueuedDocuments(limit = 200): Promise<{ id: string; workspaceId: string }[]> {
  const result = await pool.query<{ id: string; workspace_id: string }>(
    `SELECT id, workspace_id FROM documents WHERE status = 'queued' ORDER BY created_at ASC LIMIT $1`,
    [limit],
  );
  return result.rows.map((row) => ({ id: row.id, workspaceId: row.workspace_id }));
}

/** Rows abandoned by a worker that died mid-index: put them back in the queue. */
export async function requeueStaleIndexing(minutes = 10): Promise<{ id: string; workspaceId: string }[]> {
  const result = await pool.query<{ id: string; workspace_id: string }>(
    `UPDATE documents
     SET status = 'queued', index_stage = 'queued', index_stage_at = NOW(), chunk_done = 0, updated_at = NOW()
     WHERE status = 'indexing' AND updated_at < NOW() - INTERVAL '${minutes} minutes'
     RETURNING id, workspace_id`,
  );
  return result.rows.map((row) => ({ id: row.id, workspaceId: row.workspace_id }));
}

/** Kept for tooling and tests; the worker no longer polls with it. */
export async function claimNextIndexJob(): Promise<IndexJob | null> {
  // Claim and load in a single round-trip: the CTE locks one queued row, the
  // UPDATE flips it to `indexing`, and only that row joins its text payload.
  // Scanning is kept cheap by the partial index on queued/indexing rows.
  const result = await pool.query<IndexJob>(`
    WITH next_job AS (
      SELECT id
      FROM documents
      WHERE status = 'queued'
      ORDER BY created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    ),
    claimed AS (
      UPDATE documents AS d
      SET status = 'indexing', index_stage = 'chunking', index_stage_at = NOW(), chunk_total = 0, chunk_done = 0,
          attempt_count = attempt_count + 1, updated_at = NOW(), error_message = NULL
      FROM next_job
      WHERE d.id = next_job.id
      RETURNING d.id, d.workspace_id, d.filename, d.media_type, d.byte_size, d.attempt_count, d.created_at
    )
    SELECT claimed.*, c.content
    FROM claimed
    JOIN document_contents c ON c.document_id = claimed.id;
  `);
  return result.rows[0] ?? null;
}

export async function indexDocument(job: IndexJob): Promise<void> {
  try {
    const chunks = await chunkDocument(job.content, {
      documentId: job.id,
      workspaceId: job.workspace_id,
      embeddingModel: EMBEDDING_MODEL_ID,
      filename: job.filename,
      mediaType: job.media_type,
      uploadedAt: job.created_at.toISOString(),
    });

    if (chunks.length === 0) {
      throw new Error("No non-empty text chunks were generated.");
    }

    // Stage 2/3: chunking finished, embedding + upserting begins. The counters let
    // the UI render a real progress bar instead of a generic spinner.
    await updateIndexStage(job.id, { stage: "embedding", chunkTotal: chunks.length, chunkDone: 0 });

    const store = await getVectorStore();
    // Qdrant's LangChain adapter does not expose stable top-level Document IDs in
    // all versions. Delete this document's previous points before retrying, then
    // upsert fresh points with stable documentId/chunkIndex metadata.
    await deleteVectorsForDocument(job.id, job.workspace_id);
    for (let offset = 0; offset < chunks.length; offset += env.INDEX_BATCH_SIZE) {
      const batch = chunks.slice(offset, offset + env.INDEX_BATCH_SIZE);
      await store.addDocuments(batch);
      await updateIndexStage(job.id, { stage: "embedding", chunkDone: Math.min(offset + batch.length, chunks.length) });
    }

    // Record which model produced these vectors alongside the ready status: the
    // row and the vectors must agree, or retrieval and re-indexing decisions are
    // made on a false premise.
    await pool.query(
      `UPDATE documents SET status = 'ready', index_stage = 'ready', index_stage_at = NOW(), chunk_count = $2, chunk_done = $2, chunk_total = $2,
              embedding_model = $3, embedding_dim = $4, updated_at = NOW(), error_message = NULL WHERE id = $1`,
      [job.id, chunks.length, EMBEDDING_MODEL_ID, currentEmbeddingDim() ?? null],
    );
    // The searchable set just grew: retire every cached answer for this base so
    // the next question is answered with these chunks in scope.
    await bumpWorkspaceGeneration(job.workspace_id);

    console.info(
      JSON.stringify({
        event: "document.indexed",
        documentId: job.id,
        workspaceId: job.workspace_id,
        filename: job.filename,
        chunks: chunks.length,
        attempt: job.attempt_count,
      }),
    );
  } catch (error) {
    // A partial vector upsert must not leave orphaned chunks searchable.
    try {
      await deleteVectorsForDocument(job.id, job.workspace_id);
    } catch (cleanupError) {
      console.error(
        JSON.stringify({
          event: "document.index.cleanup_failed",
          documentId: job.id,
          error: errorMessage(cleanupError),
        }),
      );
    }

    await pool.query(
      `UPDATE documents SET status = 'failed', index_stage = 'failed', index_stage_at = NOW(), updated_at = NOW(), error_message = $2 WHERE id = $1`,
      [job.id, errorMessage(error).slice(0, 2000)],
    );
    console.error(
      JSON.stringify({
        event: "document.index.failed",
        documentId: job.id,
        filename: job.filename,
        attempt: job.attempt_count,
        error: errorMessage(error),
      }),
    );
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function createQueuedDocument(input: {
  workspaceId: string;
  filename: string;
  mediaType: string;
  byteSize: number;
  content: string;
  contentHash: string;
  textHash: string;
}): Promise<string> {
  const id = randomUUID();
  // Metadata row and text row are written together: a document without its text
  // (or the reverse) would either fail indexing or occupy storage invisibly.
  await db.transaction(async (tx) => {
    await tx.insert(documents).values({
      id,
      workspaceId: input.workspaceId,
      filename: input.filename,
      mediaType: input.mediaType,
      byteSize: input.byteSize,
      status: "queued",
      contentHash: input.contentHash,
      textHash: input.textHash,
    });
    await tx.insert(documentContents).values({ documentId: id, content: input.content });
  });
  return id;
}
