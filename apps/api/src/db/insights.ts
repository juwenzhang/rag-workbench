import { pool } from "./pool";

/**
 * Analytics queries. They read only data the app already records — no extra
 * client instrumentation — and they live here so the service layer stays free of
 * SQL and the queries can be profiled on their own.
 */

export interface AnswerStatsRow {
  answers: string;
  no_citation: string;
  avg_latency: string | null;
  p95_latency: string | null;
  failed: string;
}

export interface StepLatencyRow {
  node: string;
  avg_ms: string;
  p95_ms: string;
  runs: string;
}

export interface CitedDocumentRow {
  document_id: string | null;
  filename: string;
  citations: string;
}

export interface FeedbackCountsRow {
  up: string;
  down: string;
}

export interface FeedbackRow {
  id: string;
  question: string;
  rating: string;
  comment: string | null;
  created_at: Date;
}

export async function answerStats(workspaceId: string, days: number): Promise<AnswerStatsRow | undefined> {
  const result = await pool.query<AnswerStatsRow>(
    `SELECT
       (SELECT COUNT(*)::text FROM chat_messages m
          WHERE m.role = 'assistant' AND m.workspace_id = $1 AND m.created_at > NOW() - make_interval(days => $2)) AS answers,
       (SELECT COUNT(*)::text FROM chat_messages m
          WHERE m.role = 'assistant' AND m.workspace_id = $1 AND m.created_at > NOW() - make_interval(days => $2)
            AND (m.sources IS NULL OR jsonb_array_length(m.sources) = 0)) AS no_citation,
       (SELECT ROUND(AVG(latency_ms))::text FROM trace_runs
          WHERE workspace_id = $1 AND created_at > NOW() - make_interval(days => $2)) AS avg_latency,
       (SELECT ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms))::text FROM trace_runs
          WHERE workspace_id = $1 AND created_at > NOW() - make_interval(days => $2)) AS p95_latency,
       (SELECT COUNT(*)::text FROM trace_runs
          WHERE workspace_id = $1 AND created_at > NOW() - make_interval(days => $2) AND status = 'error') AS failed`,
    [workspaceId, days],
  );
  return result.rows[0];
}

export async function stepLatency(workspaceId: string, days: number): Promise<StepLatencyRow[]> {
  const result = await pool.query<StepLatencyRow>(
    `SELECT node,
            ROUND(AVG(latency_ms))::text AS avg_ms,
            ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms))::text AS p95_ms,
            COUNT(*)::text AS runs
     FROM trace_steps
     WHERE run_id IN (
       SELECT id FROM trace_runs
       WHERE workspace_id = $1 AND created_at > NOW() - make_interval(days => $2)
     )
     GROUP BY node
     ORDER BY avg_ms DESC`,
    [workspaceId, days],
  );
  return result.rows;
}

/** Which documents actually earn their place in the knowledge base. */
export async function mostCitedDocuments(workspaceId: string, days: number): Promise<CitedDocumentRow[]> {
  const result = await pool.query<CitedDocumentRow>(
    `SELECT (source ->> 'documentId') AS document_id,
            COALESCE(d.filename, source ->> 'filename', 'unknown') AS filename,
            COUNT(*)::text AS citations
     FROM chat_messages m,
          LATERAL jsonb_array_elements(m.sources) AS source
          LEFT JOIN documents d ON d.id = (source ->> 'documentId')::uuid
     WHERE m.role = 'assistant'
       AND m.workspace_id = $1
       AND m.created_at > NOW() - make_interval(days => $2)
       AND jsonb_array_length(m.sources) > 0
     GROUP BY 1, 2
     ORDER BY COUNT(*) DESC
     LIMIT 10`,
    [workspaceId, days],
  );
  return result.rows;
}

export async function feedbackCounts(owner: string, days: number): Promise<FeedbackCountsRow | undefined> {
  const result = await pool.query<FeedbackCountsRow>(
    `SELECT
       COUNT(*) FILTER (WHERE rating = 'up')::text AS up,
       COUNT(*) FILTER (WHERE rating = 'down')::text AS down
     FROM answer_feedback
     WHERE owner = $1 AND created_at > NOW() - make_interval(days => $2)`,
    [owner, days],
  );
  return result.rows[0];
}

export async function insertFeedback(input: {
  id: string;
  owner: string;
  sessionId: string | null;
  workspaceId: string;
  messageId: string | null;
  question: string;
  rating: "up" | "down";
  comment: string | null;
}): Promise<void> {
  await pool.query(
    `INSERT INTO answer_feedback (id, owner, session_id, workspace_id, message_id, question, rating, comment)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      input.id,
      input.owner,
      input.sessionId,
      input.workspaceId,
      input.messageId,
      input.question,
      input.rating,
      input.comment,
    ],
  );
}

export async function listFeedback(owner: string, rating: "up" | "down", limit: number): Promise<FeedbackRow[]> {
  const result = await pool.query<FeedbackRow>(
    `SELECT id, question, rating, comment, created_at
     FROM answer_feedback
     WHERE owner = $1 AND rating = $2
     ORDER BY created_at DESC
     LIMIT $3`,
    [owner, rating, limit],
  );
  return result.rows;
}
