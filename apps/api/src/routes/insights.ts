import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { addFeedback, listFeedbackFeed, workspaceInsights } from "../services/insights-service";
import { serviceContext } from "./context";
import { sendError, sendValidationError } from "./reply";

const feedbackSchema = z.object({
  messageId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
  question: z.string().max(500).default(""),
  rating: z.enum(["up", "down"]),
  comment: z.string().max(1000).optional(),
});

const rangeSchema = z.enum(["1", "7", "30"]).default("7");

/** Query-string parsing: the service deals in numbers, not in `?days=7`. */
function parseRange(value: unknown): number {
  const parsed = rangeSchema.safeParse(value);
  return Number(parsed.success ? parsed.data : "7");
}

/** HTTP adapter for analytics and feedback. Queries live in `db/insights.ts`. */
export async function registerInsightRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/insights", async (request) => {
    const query = (request.query ?? {}) as { days?: string; workspaceId?: string };
    return workspaceInsights(serviceContext(request), {
      days: parseRange(query.days),
      workspaceId: query.workspaceId,
    });
  });

  app.post("/api/feedback", async (request, reply) => {
    const parsed = feedbackSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendValidationError(reply, request, "invalid_feedback", parsed.error);

    try {
      return reply.code(201).send(await addFeedback(serviceContext(request), parsed.data));
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  /** The rejected answers, ranked: this is the work list. */
  app.get("/api/feedback", async (request) => {
    const query = (request.query ?? {}) as { rating?: string; limit?: string };
    const rating = query.rating === "up" || query.rating === "down" ? query.rating : "down";
    const limit = Math.min(Number(query.limit ?? 20) || 20, 100);
    return listFeedbackFeed(serviceContext(request), { rating, limit });
  });
}
