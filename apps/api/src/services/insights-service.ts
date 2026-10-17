import { randomUUID } from "node:crypto";
import {
  answerStats,
  feedbackCounts,
  insertFeedback,
  listFeedback,
  mostCitedDocuments,
  stepLatency,
} from "../db/insights";
import type { ServiceContext } from "./context";
import { resolveActiveWorkspace } from "./workspaces-service";

/**
 * Usage and answer-quality analytics.
 *
 * The point is not dashboards: it is knowing which documents a knowledge base is
 * missing (answers with no citation) and which answers people reject.
 */

export interface InsightReport {
  days: number;
  workspaceId: string;
  summary: {
    answers: number;
    noCitationAnswers: number;
    noCitationRate: number;
    avgLatencyMs: number;
    p95LatencyMs: number;
    failedRuns: number;
  };
  stepLatency: { node: string; avgMs: number; p95Ms: number; runs: number }[];
  topDocuments: { documentId: string | null; filename: string; citations: number }[];
  feedback: { up: number; down: number; satisfaction: number | null };
}

export async function workspaceInsights(
  ctx: ServiceContext,
  input: { days: number; workspaceId?: string | undefined },
): Promise<InsightReport> {
  const workspace = await resolveActiveWorkspace(ctx);
  const workspaceId = input.workspaceId ?? workspace.id;
  const { days } = input;

  const [summary, steps, documents, feedback] = await Promise.all([
    answerStats(workspaceId, days),
    stepLatency(workspaceId, days),
    mostCitedDocuments(workspaceId, days),
    feedbackCounts(ctx.owner, days),
  ]);

  const answers = Number(summary?.answers ?? 0);
  const noCitation = Number(summary?.no_citation ?? 0);
  const up = Number(feedback?.up ?? 0);
  const down = Number(feedback?.down ?? 0);

  return {
    days,
    workspaceId,
    summary: {
      answers,
      noCitationAnswers: noCitation,
      // Questions the knowledge base could not answer are the ones telling you
      // which document to upload next.
      noCitationRate: answers > 0 ? noCitation / answers : 0,
      avgLatencyMs: Number(summary?.avg_latency ?? 0),
      p95LatencyMs: Number(summary?.p95_latency ?? 0),
      failedRuns: Number(summary?.failed ?? 0),
    },
    stepLatency: steps.map((row) => ({
      node: row.node,
      avgMs: Number(row.avg_ms),
      p95Ms: Number(row.p95_ms),
      runs: Number(row.runs),
    })),
    topDocuments: documents.map((row) => ({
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
}

export async function addFeedback(
  ctx: ServiceContext,
  input: {
    messageId?: string | undefined;
    sessionId?: string | undefined;
    question: string;
    rating: "up" | "down";
    comment?: string | undefined;
  },
): Promise<{ id: string }> {
  const workspace = await resolveActiveWorkspace(ctx);
  const id = randomUUID();
  await insertFeedback({
    id,
    owner: ctx.owner,
    sessionId: input.sessionId ?? null,
    workspaceId: workspace.id,
    messageId: input.messageId ?? null,
    question: input.question,
    rating: input.rating,
    comment: input.comment ?? null,
  });
  return { id };
}

/** The rejected answers, ranked: this is the work list. */
export async function listFeedbackFeed(
  ctx: ServiceContext,
  input: { rating: "up" | "down"; limit: number },
): Promise<{ feedback: Awaited<ReturnType<typeof listFeedback>>; rating: "up" | "down" }> {
  return { feedback: await listFeedback(ctx.owner, input.rating, input.limit), rating: input.rating };
}
