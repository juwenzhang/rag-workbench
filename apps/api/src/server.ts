import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { FastifyAdapter } from "@bull-board/fastify";
import multipart from "@fastify/multipart";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import Fastify from "fastify";
import { env } from "./config/env";
import { runMigrations } from "./db/migrate";
import { pool } from "./db/pool";
import { metricsContentType, renderMetrics } from "./observability/metrics";
import { closeIndexQueue, indexQueue } from "./queue/index";
import { registerChatRoutes } from "./routes/chat";
import { registerDocumentRoutes } from "./routes/documents";
import { registerHealthRoute } from "./routes/health";
import { registerInsightRoutes } from "./routes/insights";
import { registerSessionRoutes } from "./routes/sessions";
import { registerWorkspaceRoutes } from "./routes/workspaces";

/**
 * Fastify types the handler error as `unknown`, so narrow it before reading `statusCode`.
 */
function readStatusCode(error: unknown): number {
  if (typeof error === "object" && error !== null && "statusCode" in error) {
    const value = (error as { statusCode?: unknown }).statusCode;
    if (typeof value === "number" && value >= 400) return value;
  }
  return 500;
}

function errorHandler(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
  request.log.error({ err: error, requestId: request.id }, "Unhandled request error");
  const statusCode = readStatusCode(error);
  reply.code(statusCode).send({
    error: statusCode === 413 ? "payload_too_large" : "internal_error",
    message: statusCode === 413 ? "Request payload exceeds the configured limit." : "An unexpected error occurred.",
    requestId: request.id,
  });
}

/** How long graceful shutdown may take before the process exits anyway. */
const SHUTDOWN_GRACE_MS = 10_000;
const ADMIN_PREFIX = "/admin/queues";

/**
 * Prometheus scrape target. Exposing the endpoint now means the later
 * Prometheus/Grafana deployment is just config: no code changes, no redeploy.
 */
async function registerMetricsRoute(app: FastifyInstance): Promise<void> {
  app.get("/metrics", async (_request, reply) => {
    reply.header("Content-Type", metricsContentType);
    return reply.send(await renderMetrics());
  });
}

/**
 * Bull Board shows waiting/active/failed jobs and can retry or purge them without
 * touching redis-cli. It is mounted only when ADMIN_API_TOKEN is set, behind Basic
 * Auth, because this panel can drive the queue.
 */
async function registerQueueBoard(app: FastifyInstance): Promise<void> {
  if (!env.ADMIN_API_TOKEN) {
    app.log.warn({ event: "admin.disabled" }, "Bull Board not mounted: set ADMIN_API_TOKEN to enable it");
    return;
  }

  const expected = `Basic ${Buffer.from(`admin:${env.ADMIN_API_TOKEN}`).toString("base64")}`;
  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith(ADMIN_PREFIX)) return;
    if (request.headers.authorization !== expected) {
      reply.header("WWW-Authenticate", 'Basic realm="rag-workbench-admin"');
      return reply.code(401).send("Unauthorized");
    }
  });

  const serverAdapter = new FastifyAdapter();
  await createBullBoard({ queues: [new BullMQAdapter(indexQueue)], serverAdapter });
  serverAdapter.setBasePath(ADMIN_PREFIX);
  await app.register(serverAdapter.registerPlugin(), { prefix: ADMIN_PREFIX });
  app.log.info({ event: "admin.enabled", url: ADMIN_PREFIX }, "Bull Board mounted");
}

export async function buildServer() {
  const app = Fastify({
    logger: { level: env.LOG_LEVEL },
    requestIdHeader: "x-request-id",
    bodyLimit: 1_048_576,
  });

  await app.register(multipart, {
    limits: {
      files: 1,
      fields: 5,
      parts: 6,
      fileSize: env.UPLOAD_MAX_BYTES,
      fieldSize: 16_384,
    },
  });

  await registerHealthRoute(app);
  await registerWorkspaceRoutes(app);
  await registerDocumentRoutes(app);
  await registerSessionRoutes(app);
  await registerInsightRoutes(app);
  await registerChatRoutes(app);
  await registerQueueBoard(app);
  await registerMetricsRoute(app);

  app.setNotFoundHandler((request, reply) => {
    reply.code(404).send({ error: "not_found", message: "Route not found.", requestId: request.id });
  });

  app.setErrorHandler(errorHandler);

  return app;
}

async function main(): Promise<void> {
  await runMigrations();
  const app = await buildServer();
  await app.listen({ host: "0.0.0.0", port: env.API_PORT });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "Shutting down API");
    // Never hang past the orchestrator's grace period: close cleanly, but bail out.
    const bail = setTimeout(() => {
      app.log.warn({ signal }, "Graceful shutdown timed out; forcing exit");
      process.exit(1);
    }, SHUTDOWN_GRACE_MS);
    bail.unref();
    try {
      await app.close();
      await closeIndexQueue();
      await pool.end();
    } finally {
      clearTimeout(bail);
    }
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  console.error("API startup failed", error);
  process.exit(1);
});
