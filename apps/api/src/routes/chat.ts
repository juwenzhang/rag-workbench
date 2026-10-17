import { chatRequestSchema } from "@rag/contracts";
import type { FastifyInstance } from "fastify";
import { answerQuestion, type ChatSink } from "../services/chat-service";
import { serviceContext } from "./context";
import { modelFromHeaders } from "./model-selection";
import { sendError, sendValidationError } from "./reply";

/**
 * HTTP adapter for the answer pipeline.
 *
 * Everything here is transport: validating the body, reading headers, taking over
 * the socket for Server-Sent Events, and turning a thrown error into the right
 * status (or an in-stream event once the headers are gone). The pipeline itself
 * lives in `services/chat-service.ts`.
 */
export async function registerChatRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/chat", async (request, reply) => {
    const parsed = chatRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return sendValidationError(reply, request, "invalid_chat_request", parsed.error);
    }

    const wantsStream = parsed.data.stream === true;

    /**
     * Whether the response is already owned by us. Once the headers are flushed
     * the status code is decided, so failures afterwards have to travel inside the
     * stream instead of as a 5xx.
     */
    let hijacked = false;
    /**
     * Aborted when the browser goes away (tab closed, navigation, dead
     * connection). The service stops consuming tokens, but whatever was already
     * generated is still persisted — otherwise the turn is paid for and lost.
     */
    const abort = new AbortController();
    // `request.raw` 'close' only means "the request body finished arriving" in
    // Node 16+, so it fires immediately. The response 'close' fires both when we
    // finish it and when the client vanishes; `writableEnded` tells those apart.
    reply.raw.on("close", () => {
      if (!reply.raw.writableEnded) abort.abort();
    });

    /** Retrieval plus reranking can leave the socket idle for seconds. */
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const stopHeartbeat = (): void => {
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = undefined;
    };

    const openStream = (): void => {
      if (!wantsStream || hijacked) return;
      hijacked = true;
      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        // Stops proxies (nginx) from buffering the stream until it ends.
        "X-Accel-Buffering": "no",
      });
      // A comment frame every 15s keeps proxies (`proxy_read_timeout`) from
      // dropping the connection before the first token arrives.
      heartbeat = setInterval(() => {
        if (!abort.signal.aborted) reply.raw.write(": ping\n\n");
      }, 15_000);
      // A leaked timer must never hold the process open.
      heartbeat.unref();
    };

    const write = (payload: Record<string, unknown>): void => {
      if (!wantsStream) return;
      openStream();
      if (abort.signal.aborted) return;
      reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const sink: ChatSink | undefined = wantsStream
      ? { open: openStream, token: (text) => write({ type: "token", text }) }
      : undefined;

    try {
      const envelope = await answerQuestion(
        // The abort signal is transport state, so it is added here rather than
        // being read from the request inside the service.
        { ...serviceContext(request), signal: abort.signal },
        {
          question: parsed.data.question,
          sessionId: parsed.data.sessionId,
          workspaceId: parsed.data.workspaceId,
          selection: modelFromHeaders(request.headers as Record<string, unknown>),
          sink,
        },
      );

      stopHeartbeat();
      const body = { ...envelope, requestId: request.id };
      if (!wantsStream) return reply.send(body);

      write({ type: "done", ...body });
      reply.raw.end();
      return;
    } catch (error) {
      stopHeartbeat();
      // Headers are already gone: the failure has to be delivered as an event.
      if (hijacked) {
        write({
          type: "error",
          message: "The retrieval or model request failed. Check the API logs and service health, then try again.",
        });
        reply.raw.end();
        return;
      }
      // `AppError` (e.g. a missing model key) keeps its own status; anything else
      // is reported as a failed upstream generation.
      return sendError(reply, request, error, {
        statusCode: 502,
        code: "rag_chat_failed",
        message: "The retrieval or model request failed. Check the API logs and service health, then try again.",
      });
    }
  });
}
