import type { ChatSession, MemoryFact, StoredChatMessage } from "@rag/contracts";
import { invalidateSessionList, listCacheKeys, readListCache, readSessionListRev, writeListCache } from "../cache/keys";
import {
  createSession,
  deleteSession,
  getSession,
  listMemories,
  listRecentMessages,
  listSessions,
  updateSession,
} from "../db/sessions";
import type { ServiceContext } from "./context";
import { invalid, notFound } from "./errors";
import { assertUuid } from "./ids";
import { resolveActiveWorkspace } from "./workspaces-service";

/** How many turns the UI loads when reopening a conversation. */
const HISTORY_LIMIT = 200;
/** The sidebar is a recent list, not an archive. */
const SESSION_LIST_LIMIT = 50;

/**
 * Conversations the sidebar should show: the owner's, narrowed to the knowledge
 * base in play. Switching bases switches the history with it, so a conversation
 * grounded in another base never appears here.
 */
export async function listOwnedSessions(ctx: ServiceContext): Promise<{ sessions: ChatSession[] }> {
  const workspaceId = ctx.requestedWorkspaceId;
  const rev = await readSessionListRev(ctx.owner);
  const key = listCacheKeys.sessions(ctx.owner, workspaceId, rev);
  const cached = await readListCache<{ sessions: ChatSession[] }>(key);
  if (cached) return cached;

  const payload = {
    sessions: await listSessions(ctx.owner, { workspaceId: workspaceId ?? undefined, limit: SESSION_LIST_LIMIT }),
  };
  await writeListCache(key, payload);
  return payload;
}

export async function addSession(
  ctx: ServiceContext,
  input: { title?: string | undefined; workspaceId?: string | undefined },
): Promise<{ session: ChatSession }> {
  // An explicit workspace in the body wins; otherwise fall back to the one the
  // client selected with a header.
  const workspaceId = input.workspaceId ?? (await resolveActiveWorkspace(ctx)).id;
  const session = await createSession(ctx.owner, input.title, workspaceId);
  await invalidateSessionList(ctx.owner);
  return { session };
}

export async function readSession(
  ctx: ServiceContext,
  id: string,
): Promise<{ session: ChatSession; messages: StoredChatMessage[]; memory: { summary: string; facts: MemoryFact[] } }> {
  assertUuid(id, "invalid_session_id", "Session ID");
  const session = await getSession(id, ctx.owner);
  if (!session) throw notFound("session_not_found", "Session not found.");

  const [messages, facts] = await Promise.all([listRecentMessages(id, HISTORY_LIMIT), listMemories(id)]);
  return { session, messages, memory: { summary: session.summary, facts } };
}

export async function editSession(
  ctx: ServiceContext,
  id: string,
  // A null `workspaceId` detaches the conversation from any knowledge base.
  input: { title?: string | undefined; workspaceId?: string | null | undefined },
): Promise<{ session: ChatSession }> {
  if (input.title === undefined && input.workspaceId === undefined) {
    throw invalid("invalid_session_request", "Provide a title or a workspaceId.");
  }

  assertUuid(id, "invalid_session_id", "Session ID");
  const existing = await getSession(id, ctx.owner);
  if (!existing) throw notFound("session_not_found", "Session not found.");

  /**
   * Re-pointing a conversation at another knowledge base keeps its history while
   * sending all later turns to the new base.
   */
  const patch: { title?: string; workspaceId?: string | null } = {};
  if (input.title !== undefined) patch.title = input.title;
  if (input.workspaceId !== undefined) patch.workspaceId = input.workspaceId;

  const session = await updateSession(id, patch);
  if (!session) throw notFound("session_not_found", "Session not found.");
  await invalidateSessionList(ctx.owner);
  return { session };
}

export async function removeSession(ctx: ServiceContext, id: string): Promise<void> {
  assertUuid(id, "invalid_session_id", "Session ID");
  const session = await getSession(id, ctx.owner);
  if (!session) throw notFound("session_not_found", "Session not found.");

  await deleteSession(id);
  await invalidateSessionList(ctx.owner);
}
