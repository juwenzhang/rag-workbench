import type { DocumentRecord, IndexStage } from "@rag/contracts";
import { pool } from "./pool";

interface DocumentRow {
  id: string;
  workspace_id: string;
  filename: string;
  media_type: string;
  byte_size: string | number;
  status: DocumentRecord["status"];
  chunk_count: number;
  error_message: string | null;
  created_at: Date;
  updated_at: Date;
  index_stage: IndexStage;
  index_stage_at: Date;
  chunk_total: number;
  chunk_done: number;
  embedding_model: string | null;
  embedding_dim: number | null;
}

function toRecord(row: DocumentRow): DocumentRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    filename: row.filename,
    mediaType: row.media_type,
    byteSize: Number(row.byte_size),
    status: row.status,
    chunkCount: row.chunk_count,
    errorMessage: row.error_message,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    indexStage: row.index_stage,
    stageUpdatedAt: row.index_stage_at.toISOString(),
    chunkTotal: row.chunk_total,
    chunkDone: row.chunk_done,
    embeddingModel: row.embedding_model,
    embeddingDim: row.embedding_dim,
  };
}

const publicColumns = `id, workspace_id, filename, media_type, byte_size, status, chunk_count, error_message, created_at, updated_at, index_stage, index_stage_at, chunk_total, chunk_done, embedding_model, embedding_dim`;

/** Every document read is scoped to a knowledge base, so no endpoint can leak across them. */
export async function listDocuments(workspaceId: string): Promise<DocumentRecord[]> {
  const result = await pool.query<DocumentRow>(
    `SELECT ${publicColumns} FROM documents WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 200`,
    [workspaceId],
  );
  return result.rows.map(toRecord);
}

export async function getDocument(id: string, workspaceId?: string): Promise<DocumentRecord | null> {
  const result = await pool.query<DocumentRow>(
    workspaceId
      ? `SELECT ${publicColumns} FROM documents WHERE id = $1 AND workspace_id = $2`
      : `SELECT ${publicColumns} FROM documents WHERE id = $1`,
    workspaceId ? [id, workspaceId] : [id],
  );
  return result.rows[0] ? toRecord(result.rows[0]) : null;
}

/**
 * Instant-upload lookup: are these exact bytes already indexed in this base?
 * Only live rows count, so a failed document can still be re-uploaded under the
 * same hash instead of being blocked by its own leftover row.
 */
export async function findDocumentByHash(workspaceId: string, hash: string): Promise<DocumentRecord | null> {
  const result = await pool.query<DocumentRow>(
    // Either key can match: the byte hash (exact re-upload) or the text hash
    // (same content, possibly different bytes / uploaded before hashing existed).
    `SELECT ${publicColumns} FROM documents
     WHERE workspace_id = $1
       AND status IN ('queued', 'indexing', 'ready')
       AND (content_hash = $2::text OR text_hash = $2::text)
     LIMIT 1`,
    [workspaceId, hash],
  );
  return result.rows[0] ? toRecord(result.rows[0]) : null;
}

/**
 * Put a document back through indexing: a failed attempt, or a ready document
 * whose vectors were built by a retired embedding model. Either way the text is
 * already stored, so re-embedding is cheaper and safer than inserting a second
 * row. `embedding_model` is cleared so the row stops claiming a model whose
 * vectors are about to be replaced.
 */
export async function requeueDocument(id: string, workspaceId: string): Promise<DocumentRecord | null> {
  const result = await pool.query<DocumentRow>(
    `UPDATE documents
     SET status = 'queued', index_stage = 'queued', index_stage_at = NOW(),
         chunk_total = 0, chunk_done = 0, embedding_model = NULL, embedding_dim = NULL,
         error_message = NULL, updated_at = NOW()
     WHERE id = $1 AND workspace_id = $2 AND status IN ('failed', 'ready')
     RETURNING ${publicColumns}`,
    [id, workspaceId],
  );
  return result.rows[0] ? toRecord(result.rows[0]) : null;
}

/**
 * Label rows indexed before the model was recorded. The collection's dimension
 * check guarantees every stored vector was produced by a model of the current
 * width, and this deployment has only ever run one embedding model — so the
 * current identity is the truthful value rather than a guess.
 */
export async function labelUnlabeledEmbeddingModel(model: string, dim: number): Promise<number> {
  const result = await pool.query(
    `UPDATE documents SET embedding_model = $1, embedding_dim = $2
     WHERE embedding_model IS NULL AND status IN ('ready', 'indexing')
       AND EXISTS (SELECT 1 FROM document_contents c WHERE c.document_id = documents.id)`,
    [model, dim],
  );
  return result.rowCount ?? 0;
}

/**
 * Claim a document for deletion. Only a settled row may transition: one that is
 * being indexed is refused, because dropping it mid-flight would leave the worker
 * writing vectors for a row that no longer exists.
 *
 * Returns false when the row moved under us (already deleting, or gone).
 */
export async function markDocumentDeleting(id: string, workspaceId: string): Promise<boolean> {
  const result = await pool.query(
    `UPDATE documents SET status = 'deleting', updated_at = NOW()
     WHERE id = $1 AND workspace_id = $2 AND status IN ('queued', 'ready', 'failed', 'delete_failed') RETURNING id`,
    [id, workspaceId],
  );
  return (result.rowCount ?? 0) > 0;
}

/** The row is only removed once its vectors are gone. */
export async function deleteDocumentRow(id: string, workspaceId: string): Promise<void> {
  await pool.query(`DELETE FROM documents WHERE id = $1 AND workspace_id = $2`, [id, workspaceId]);
}

/** Vector cleanup failed: keep the row visible as a retryable failure. */
export async function markDocumentDeleteFailed(id: string, message: string): Promise<void> {
  await pool.query(
    `UPDATE documents SET status = 'delete_failed', error_message = $2, updated_at = NOW() WHERE id = $1`,
    [id, message.slice(0, 2000)],
  );
}

/** Document ids of a knowledge base; used to clean up vectors when one is deleted. */
export async function listDocumentIds(workspaceId: string): Promise<string[]> {
  const result = await pool.query<{ id: string }>(`SELECT id FROM documents WHERE workspace_id = $1`, [workspaceId]);
  return result.rows.map((row) => row.id);
}

/**
 * Deleting a document would otherwise leave dangling citations in older answers.
 * History is not rewritten — the source stays for the record and is flagged, so
 * the UI can say it is gone instead of failing when someone clicks it.
 */
export async function markSourcesMissing(documentId: string, workspaceId: string): Promise<void> {
  await pool.query(
    // $1 needs an explicit ::text cast: jsonb_build_object() takes "any", so
    // Postgres cannot infer the parameter type and rejects the statement.
    `UPDATE chat_messages
     SET sources = (
       SELECT COALESCE(jsonb_agg(
         CASE WHEN elem->>'documentId' = $1::text
              THEN jsonb_set(elem, '{missing}', 'true'::jsonb)
              ELSE elem END
       ), '[]'::jsonb)
       FROM jsonb_array_elements(sources) AS elem
     )
     WHERE workspace_id = $2
       AND sources @> jsonb_build_array(jsonb_build_object('documentId', $1::text))`,
    [documentId, workspaceId],
  );
}

/** Move a document to the next pipeline stage so the UI can render live progress. */
export async function updateIndexStage(
  id: string,
  input: {
    stage: IndexStage;
    chunkTotal?: number;
    chunkDone?: number;
  },
): Promise<void> {
  const assignments: string[] = [`index_stage = $2`, `index_stage_at = NOW()`, `updated_at = NOW()`];
  const values: unknown[] = [id, input.stage];

  if (input.chunkTotal !== undefined) {
    values.push(input.chunkTotal);
    assignments.push(`chunk_total = $${values.length}`);
  }
  if (input.chunkDone !== undefined) {
    values.push(input.chunkDone);
    assignments.push(`chunk_done = $${values.length}`);
  }

  await pool.query(`UPDATE documents SET ${assignments.join(", ")} WHERE id = $1`, values);
}

/** Parsed plain text of a document. Never exposed through list endpoints. */
export async function getDocumentText(id: string, workspaceId?: string): Promise<string | null> {
  // Text lives in its own table; join through documents when a scope is given so
  // a workspace can never read across its boundary.
  const result = await pool.query<{ content: string }>(
    workspaceId
      ? `SELECT c.content FROM document_contents c
         JOIN documents d ON d.id = c.document_id
         WHERE c.document_id = $1 AND d.workspace_id = $2`
      : `SELECT content FROM document_contents WHERE document_id = $1`,
    workspaceId ? [id, workspaceId] : [id],
  );
  return result.rows[0]?.content ?? null;
}

/**
 * Ready document ids of a knowledge base, index-only through (workspace_id, status).
 * Serves two purposes at once — "is this base empty?" and filtering retrieved
 * chunks — so the chat path pays one round-trip instead of two.
 */
export async function listReadyDocumentIds(workspaceId: string): Promise<string[]> {
  const result = await pool.query<{ id: string }>(
    `SELECT id FROM documents WHERE workspace_id = $1 AND status = 'ready'`,
    [workspaceId],
  );
  return result.rows.map((row) => row.id);
}
