import type { FastifyInstance } from "fastify";
import { probeHealth } from "../services/health-service";

/**
 * Liveness/readiness for orchestrators and the UI status strip. 503 is deliberate
 * on degradation: a load balancer should stop sending traffic, not guess.
 */
export async function registerHealthRoute(app: FastifyInstance): Promise<void> {
  app.get("/api/health", async (request, reply) => {
    const headerKey = request.headers["x-deepseek-api-key"];
    const report = await probeHealth({
      headerKeyProvided: typeof headerKey === "string" && headerKey.trim().length > 0,
    });
    return reply.code(report.status === "ok" ? 200 : 503).send(report);
  });
}
