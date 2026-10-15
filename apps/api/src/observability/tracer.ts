import { randomUUID } from "node:crypto";
import { db } from "../db/pool.js";
import { traceRuns, traceSteps } from "../db/schema.js";
import { chatStepDuration } from "./metrics.js";

/**
 * The vocabulary here is LangGraph's on purpose. The D-stage migration will emit
 * one trace run per graph invocation and one step per node/tool call, so neither
 * the tables nor the panel need to change shape when that lands.
 */
export type StepKind = "node" | "tool" | "llm" | "retrieval" | "store";

interface StepRecord {
  id: string;
  runId: string;
  parentId: string | null;
  node: string;
  kind: StepKind;
  name: string;
  summary: string;
  inputPreview: string | null;
  outputPreview: string | null;
  latencyMs: number;
  metadata: Record<string, unknown>;
  startedAt: Date;
  endedAt: Date;
}

interface SpanPatch {
  summary?: string;
  outputPreview?: string;
  metadata?: Record<string, unknown>;
}

export interface Span {
  id: string;
  end(patch?: SpanPatch): void;
  fail(error: unknown): void;
}

export interface TraceRun {
  id: string;
  span(spec: { node: string; kind: StepKind; name: string; inputPreview?: string; parentId?: string }): Span;
  finish(patch: { answer?: string; error?: unknown }): void;
}

const ANSWER_LIMIT = 8000;
const PREVIEW_LIMIT = 500;

function clip(value: string | null | undefined, limit: number): string | null {
  if (!value) return null;
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function startTrace(input: {
  traceId: string;
  kind: string;
  owner: string;
  sessionId?: string | null;
  workspaceId?: string | null;
  question: string;
}): TraceRun {
  const runId = randomUUID();
  const startedAt = new Date();
  const steps: StepRecord[] = [];
  let finished = false;

  return {
    id: runId,
    span(spec) {
      const stepId = randomUUID();
      const stepStart = Date.now();
      const started = new Date();
      let closed = false;

      const close = (status: string, patch: SpanPatch = {}, error?: unknown) => {
        if (closed) return;
        closed = true;
        const metadata = { ...(patch.metadata ?? {}) };
        if (error !== undefined) metadata.error = messageOf(error);
        steps.push({
          id: stepId,
          runId,
          parentId: spec.parentId ?? null,
          node: spec.node,
          kind: spec.kind,
          name: spec.name,
          summary: patch.summary ?? (error !== undefined ? "failed" : "ok"),
          inputPreview: clip(spec.inputPreview, PREVIEW_LIMIT),
          outputPreview: clip(patch.outputPreview, PREVIEW_LIMIT),
          latencyMs: Date.now() - stepStart,
          metadata: { ...metadata, status },
          startedAt: started,
          endedAt: new Date(),
        });
      };

      return {
        id: stepId,
        end: (patch) => close("ok", patch),
        fail: (error) => close("error", {}, error),
      };
    },

    finish(patch) {
      if (finished) return;
      finished = true;
      const latencyMs = Date.now() - startedAt.getTime();
      const run = {
        id: runId,
        traceId: input.traceId,
        kind: input.kind,
        owner: input.owner,
        sessionId: input.sessionId ?? null,
        workspaceId: input.workspaceId ?? null,
        question: clip(input.question, PREVIEW_LIMIT) ?? "",
        answer: clip(patch.answer, ANSWER_LIMIT) ?? "",
        status: patch.error !== undefined ? "error" : "ok",
        error: patch.error !== undefined ? clip(messageOf(patch.error), 1000) : null,
        latencyMs,
        createdAt: startedAt,
      };
      // Per-stage latency comes straight from the spans, so no caller has to
      // instrument timing twice (once for the trace, once for the histogram).
      for (const step of steps) {
        const status = typeof step.metadata.status === "string" ? step.metadata.status : "ok";
        chatStepDuration.observe({ step: step.node, status }, step.latencyMs);
      }

      // Fire and forget: a request must never wait for, or fail on, its own trace.
      void (async () => {
        try {
          await db.transaction(async (tx) => {
            await tx.insert(traceRuns).values(run);
            if (steps.length > 0) await tx.insert(traceSteps).values(steps);
          });
        } catch (error) {
          console.warn(JSON.stringify({ event: "trace.persist_failed", runId, error: messageOf(error) }));
        }
      })();
    },
  };
}
