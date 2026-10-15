import { createSessionSchema, updateSessionSchema } from "@rag/contracts";
import type { FastifyInstance } from "fastify";
import { invalidateSessionList, listCacheKeys, readListCache, writeListCache } from "../cache/keys.js";
import {
  createSession,
  deleteSession,
  getSession,
  listMemories,
  listRecentMessages,
  listSessions,
  updateSession,
} from "../db/sessions.js";
import { activeWorkspace, ownerOf } from "./context.js";

/** How many turns the UI loads when reopening a conversation. */
const HISTORY_LIMIT = 200;

export async function registerSessionRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/sessions", async (request) => {
    const owner = ownerOf(request);
    const key = listCacheKeys.sessions(owner);
    const cached = await readListCache<{ sessions: unknown[] }>(key);
    if (cached) return cached;

    const payload = { sessions: await listSessions(owner) };
    await writeListCache(key, payload);
    return payload;
  });

  app.post("/api/sessions", async (request, reply) => {
    const parsed = createSessionSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_session_request",
        message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
        requestId: request.id,
      });
    }
    const workspace = parsed.data.workspaceId ? { id: parsed.data.workspaceId } : await activeWorkspace(request);
    const session = await createSession(ownerOf(request), parsed.data.title, workspace.id);
    await invalidateSessionList(ownerOf(request));
    return reply.code(201).send({ session });
  });

  app.get("/api/sessions/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const session = await getSession(id, ownerOf(request));
    if (!session) {
      return reply.code(404).send({ error: "session_not_found", message: "Session not found.", requestId: request.id });
    }
    const [messages, facts] = await Promise.all([listRecentMessages(id, HISTORY_LIMIT), listMemories(id)]);
    return reply.send({
      session,
      messages,
      memory: { summary: session.summary, facts },
    });
  });

  app.patch("/api/sessions/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = updateSessionSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_session_request",
        message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
        requestId: request.id,
      });
    }
    const existingSession = await getSession(id, ownerOf(request));
    if (!existingSession) {
      return reply.code(404).send({ error: "session_not_found", message: "Session not found.", requestId: request.id });
    }
    if (parsed.data.title === undefined && parsed.data.workspaceId === undefined) {
      return reply.code(400).send({
        error: "invalid_session_request",
        message: "Provide a title or a workspaceId.",
        requestId: request.id,
      });
    }
    // Re-pointing a conversation at another knowledge base keeps its history while
    // sending all later turns to the new base.
    const patch: { title?: string; workspaceId?: string | null } = {};
    if (parsed.data.title !== undefined) patch.title = parsed.data.title;
    if (parsed.data.workspaceId !== undefined) patch.workspaceId = parsed.data.workspaceId;
    const session = await updateSession(id, patch);
    if (!session) {
      return reply.code(404).send({ error: "session_not_found", message: "Session not found.", requestId: request.id });
    }
    await invalidateSessionList(ownerOf(request));
    return reply.send({ session });
  });

  app.delete("/api/sessions/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const owner = ownerOf(request);
    const session = await getSession(id, owner);
    if (!session) {
      return reply.code(404).send({ error: "session_not_found", message: "Session not found.", requestId: request.id });
    }
    await deleteSession(id);
    await invalidateSessionList(owner);
    return reply.code(204).send();
  });
}
