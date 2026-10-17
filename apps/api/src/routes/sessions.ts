import { createSessionSchema, updateSessionSchema } from "@rag/contracts";
import type { FastifyInstance } from "fastify";
import { addSession, editSession, listOwnedSessions, readSession, removeSession } from "../services/sessions-service";
import { serviceContext } from "./context";
import { sendError, sendValidationError } from "./reply";

/** HTTP adapter for conversations. Behaviour lives in the service. */
export async function registerSessionRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/sessions", async (request) => listOwnedSessions(serviceContext(request)));

  app.post("/api/sessions", async (request, reply) => {
    const parsed = createSessionSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendValidationError(reply, request, "invalid_session_request", parsed.error);

    try {
      const result = await addSession(serviceContext(request), parsed.data);
      return reply.code(201).send(result);
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/sessions/:id", async (request, reply) => {
    try {
      return reply.send(await readSession(serviceContext(request), request.params.id));
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  app.patch<{ Params: { id: string } }>("/api/sessions/:id", async (request, reply) => {
    const parsed = updateSessionSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendValidationError(reply, request, "invalid_session_request", parsed.error);

    try {
      return reply.send(await editSession(serviceContext(request), request.params.id, parsed.data));
    } catch (error) {
      return sendError(reply, request, error);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/sessions/:id", async (request, reply) => {
    try {
      await removeSession(serviceContext(request), request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return sendError(reply, request, error);
    }
  });
}
