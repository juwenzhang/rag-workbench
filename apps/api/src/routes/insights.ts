import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { activeWorkspace, ownerOf } from "./context.js";

/**
 * Usage and answer-quality analytics, derived entirely from data the app already
 * records — no extra client instrumentation. The point is not dashboards: it is
 * knowing which documents a knowledge base is missing and which answers people
 * reject.
 */
const feedbackSchema = z.object({
  messageId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
  question: z.string().max(500).default(""),
  rating: z.enum(["up", "down"]),
  comment: z.string().max(1000).optional(),
});

const rangeSchema = z.enum(["1", "7", "30"]).default("7");

function parseRange(value: unknown): number {
  const parsed = rangeSchema.safeParse(value);
  return Number(parsed.success ? parsed.data : "7");
}

export async function registerInsightRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/insights", async (request) => {
    const owner = ownerOf(request);
    const query = (request.query ?? {}) as { days?: string; workspaceId?: string };
    const days = parseRange(query.days);
    const workspace = await activeWorkspace(request);
    const workspaceId = query.workspaceId ?? workspace.id;

    const summary = await pool.query<{
      answers: string;
      no_citation: string;
      avg_latency: string | null;
      p95_latency: string | null;
      failed: string;
    }>(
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

    const steps = await pool.query<{ node: string; avg_ms: string; p95_ms: string; runs: string }>(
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

    // Which documents actually earn their place in the knowledge base.
    const documents = await pool.query<{ document_id: string; filename: string; citations: string }>(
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

    const feedback = await pool.query<{ up: string; down: string }>(
      `SELECT
         COUNT(*) FILTER (WHERE rating = 'up')::text AS up,
         COUNT(*) FILTER (WHERE rating = 'down')::text AS down
       FROM answer_feedback
       WHERE owner = $1 AND created_at > NOW() - make_interval(days => $2)`,
      [owner, days],
    );

    const answers = Number(summary.rows[0]?.answers ?? 0);
    const noCitation = Number(summary.rows[0]?.no_citation ?? 0);
    const up = Number(feedback.rows[0]?.up ?? 0);
    const down = Number(feedback.rows[0]?.down ?? 0);

    return {
      days,
      workspaceId,
      summary: {
        answers,
        noCitationAnswers: noCitation,
        // Questions the knowledge base could not answer are the ones telling you
        // which document to upload next.
        noCitationRate: answers > 0 ? noCitation / answers : 0,
        avgLatencyMs: Number(summary.rows[0]?.avg_latency ?? 0),
        p95LatencyMs: Number(summary.rows[0]?.p95_latency ?? 0),
        failedRuns: Number(summary.rows[0]?.failed ?? 0),
      },
      stepLatency: steps.rows.map((row) => ({
        node: row.node,
        avgMs: Number(row.avg_ms),
        p95Ms: Number(row.p95_ms),
        runs: Number(row.runs),
      })),
      topDocuments: documents.rows.map((row) => ({
        documentId: row.document_id,
        filename: row.filename,
        citations: Number(row.citations),
      })),
      feedback: {
        up,
        down,
        satisfaction: up + down > 0 ? up / (up + down) : null,
      },
    };
  });

  app.post("/api/feedback", async (request, reply) => {
    const parsed = feedbackSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_feedback",
        message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
        requestId: request.id,
      });
    }
    const owner = ownerOf(request);
    const workspace = await activeWorkspace(request);
    const id = randomUUID();
    await pool.query(
      `INSERT INTO answer_feedback (id, owner, session_id, workspace_id, message_id, question, rating, comment)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        owner,
        parsed.data.sessionId ?? null,
        workspace.id,
        parsed.data.messageId ?? null,
        parsed.data.question,
        parsed.data.rating,
        parsed.data.comment ?? null,
      ],
    );
    return reply.code(201).send({ id });
  });

  /** The rejected answers, ranked: this is the work list. */
  app.get("/api/feedback", async (request) => {
    const owner = ownerOf(request);
    const query = (request.query ?? {}) as { rating?: string; limit?: string };
    const rating = query.rating === "up" || query.rating === "down" ? query.rating : "down";
    const limit = Math.min(Number(query.limit ?? 20) || 20, 100);

    const result = await pool.query<{
      id: string;
      question: string;
      rating: string;
      comment: string | null;
      created_at: Date;
    }>(
      `SELECT id, question, rating, comment, created_at
       FROM answer_feedback
       WHERE owner = $1 AND rating = $2
       ORDER BY created_at DESC
       LIMIT $3`,
      [owner, rating, limit],
    );
    return { feedback: result.rows, rating };
  });
}
