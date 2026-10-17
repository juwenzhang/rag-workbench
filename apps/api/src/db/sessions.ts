import { randomUUID } from "node:crypto";
import type { ChatSession, ChatSource, MemoryFact, StoredChatMessage } from "@rag/contracts";
import { pool } from "./pool";

interface SessionRow {
  id: string;
  title: string;
  summary: string;
  workspace_id: string | null;
  workspace_name: string | null;
  message_count: number;
  memory_count: number;
  created_at: Date;
  updated_at: Date;
  last_message_at: Date | null;
}

interface MessageRow {
  id: string;
  session_id: string;
  workspace_id?: string | null;
  workspace_name?: string | null;
  role: StoredChatMessage["role"];
  content: string;
  sources: unknown;
  meta: unknown;
  created_at: Date;
}

interface MemoryRow {
  id: string;
  content: string;
  created_at: Date;
}

const sessionColumns = `
  s.id, s.title, s.summary, s.created_at, s.updated_at, s.workspace_id,
  w.name AS workspace_name,
  COALESCE(m.message_count, 0)::int AS message_count,
  COALESCE(f.memory_count, 0)::int AS memory_count,
  m.last_message_at
`;

/**
 * Aggregates are pulled per session with LATERAL instead of GROUP BY over the
 * whole message table: the planner resolves the owner's most recent N sessions
 * straight from `chat_sessions_owner_updated_idx`, then counts only those rows.
 * The previous form summarised every conversation of every visitor on each call.
 */
const sessionJoins = `
  FROM chat_sessions s
  LEFT JOIN workspaces w ON w.id = s.workspace_id
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS message_count, MAX(created_at) AS last_message_at
    FROM chat_messages cm WHERE cm.session_id = s.id
  ) m ON TRUE
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS memory_count
    FROM chat_memories cm WHERE cm.session_id = s.id
  ) f ON TRUE
`;

function toSession(row: SessionRow): ChatSession {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    workspaceId: row.workspace_id ?? null,
    workspaceName: row.workspace_name ?? null,
    messageCount: row.message_count,
    memoryCount: row.memory_count,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    lastMessageAt: row.last_message_at ? row.last_message_at.toISOString() : null,
  };
}

function toMessage(row: MessageRow): StoredChatMessage {
  const meta = (row.meta ?? {}) as Partial<{
    retrievalCount: number | null;
    reranked: boolean | null;
    rerankMode: string | null;
    candidateCount: number | null;
    provider: string | null;
    model: string | null;
  }>;
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content,
    workspaceId: row.workspace_id ?? null,
    workspaceName: row.workspace_name ?? null,
    sources: (row.sources ?? []) as ChatSource[],
    retrievalCount: meta.retrievalCount ?? null,
    reranked: meta.reranked ?? null,
    rerankMode: meta.rerankMode ?? null,
    candidateCount: meta.candidateCount ?? null,
    provider: meta.provider ?? null,
    model: meta.model ?? null,
    createdAt: row.created_at.toISOString(),
  };
}

/**
 * Sessions are scoped per browser identity (`owner`, sent as `x-user-id`), so two
 * people using the same deployment only ever see their own conversations.
 *
 * Passing `workspaceId` narrows that to one knowledge base: conversations belong
 * to the base they are currently grounded in, and switching bases should switch
 * the history with it. Rows whose `workspace_id` is null (an explicitly detached
 * conversation) belong to no base and are therefore not listed anywhere.
 */
export async function listSessions(
  owner: string,
  options: { workspaceId?: string | undefined; limit?: number } = {},
): Promise<ChatSession[]> {
  const limit = options.limit ?? 50;
  const params: unknown[] = [owner, limit];
  let scope = "WHERE s.owner = $1";
  if (options.workspaceId) {
    params.push(options.workspaceId);
    scope += " AND s.workspace_id = $3";
  }

  // Ordering uses the session row, which every append touches, so the planner can
  // walk (owner, updated_at desc) and stop after `limit` rows rather than
  // aggregating every conversation first.
  const result = await pool.query<SessionRow>(
    `SELECT ${sessionColumns} ${sessionJoins} ${scope}
     ORDER BY s.updated_at DESC LIMIT $2`,
    params,
  );
  return result.rows.map(toSession);
}

export async function getSession(id: string, owner?: string): Promise<ChatSession | null> {
  const params: unknown[] = [id];
  let clause = `WHERE s.id = $1`;
  if (owner !== undefined) {
    params.push(owner);
    clause += ` AND s.owner = $2`;
  }
  const result = await pool.query<SessionRow>(`SELECT ${sessionColumns} ${sessionJoins} ${clause}`, params);
  return result.rows[0] ? toSession(result.rows[0]) : null;
}

export async function createSession(owner: string, title?: string, workspaceId?: string): Promise<ChatSession> {
  const id = randomUUID();
  await pool.query(`INSERT INTO chat_sessions (id, title, owner, workspace_id) VALUES ($1, $2, $3, $4)`, [
    id,
    title?.trim() || "新的对话",
    owner,
    workspaceId ?? null,
  ]);
  const created = await getSession(id, owner);
  if (!created) throw new Error("Chat session could not be loaded right after insert.");
  return created;
}

/**
 * A conversation points at one knowledge base at a time, but that pointer can move:
 * switching bases mid-chat keeps the history while later turns ground themselves in
 * the new base (each message records the one it actually used).
 */
export async function updateSession(
  id: string,
  input: { title?: string; workspaceId?: string | null },
): Promise<ChatSession | null> {
  const assignments: string[] = [`updated_at = NOW()`];
  const values: unknown[] = [id];

  if (input.title !== undefined) {
    values.push(input.title.trim());
    assignments.push(`title = $${values.length}`);
  }
  if (input.workspaceId !== undefined) {
    values.push(input.workspaceId);
    assignments.push(`workspace_id = $${values.length}`);
  }

  await pool.query(`UPDATE chat_sessions SET ${assignments.join(", ")} WHERE id = $1`, values);
  return getSession(id);
}

export async function deleteSession(id: string): Promise<boolean> {
  const result = await pool.query(`DELETE FROM chat_sessions WHERE id = $1`, [id]);
  return (result.rowCount ?? 0) > 0;
}

/** Persist one turn and bump the session timestamp so it sorts as most recent. */
export async function appendMessage(input: {
  sessionId: string;
  role: StoredChatMessage["role"];
  content: string;
  workspaceId?: string | null;
  sources?: ChatSource[];
  meta?: Record<string, unknown>;
}): Promise<StoredChatMessage> {
  const id = randomUUID();
  const result = await pool.query<MessageRow>(
    `INSERT INTO chat_messages (id, session_id, role, content, sources, meta, workspace_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
     RETURNING id, session_id, role, content, sources, meta, workspace_id, created_at`,
    [
      id,
      input.sessionId,
      input.role,
      input.content,
      JSON.stringify(input.sources ?? []),
      JSON.stringify(input.meta ?? {}),
      input.workspaceId ?? null,
    ],
  );
  await pool.query(`UPDATE chat_sessions SET updated_at = NOW() WHERE id = $1`, [input.sessionId]);
  const row = result.rows[0];
  if (!row) throw new Error(`Failed to persist chat message for session ${input.sessionId}`);
  return toMessage(row);
}

/** Oldest-first tail of the conversation, used as the short-term memory window. */
export async function listRecentMessages(sessionId: string, limit: number): Promise<StoredChatMessage[]> {
  const result = await pool.query<MessageRow>(
    `SELECT id, session_id, role, content, sources, meta, created_at
     FROM chat_messages WHERE session_id = $1
     ORDER BY created_at DESC, id DESC LIMIT $2`,
    [sessionId, Math.max(1, limit)],
  );
  return result.rows.reverse().map(toMessage);
}

export async function countMessages(sessionId: string): Promise<number> {
  const result = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM chat_messages WHERE session_id = $1`,
    [sessionId],
  );
  return Number(result.rows[0]?.count ?? 0);
}

/** Messages that have not been folded into the rolling summary yet. */
export async function listMessagesSince(sessionId: string, offset: number): Promise<StoredChatMessage[]> {
  const result = await pool.query<MessageRow>(
    `SELECT id, session_id, role, content, sources, meta, created_at
     FROM chat_messages WHERE session_id = $1
     ORDER BY created_at ASC, id ASC OFFSET $2`,
    [sessionId, Math.max(0, offset)],
  );
  return result.rows.map(toMessage);
}

export async function listMemories(sessionId: string): Promise<MemoryFact[]> {
  const result = await pool.query<MemoryRow>(
    `SELECT id, content, created_at FROM chat_memories WHERE session_id = $1 ORDER BY created_at ASC`,
    [sessionId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    content: row.content,
    createdAt: row.created_at.toISOString(),
  }));
}

export async function getSummaryState(sessionId: string): Promise<{ summary: string; summaryMessageCount: number }> {
  const result = await pool.query<{ summary: string; summary_message_count: number }>(
    `SELECT summary, summary_message_count FROM chat_sessions WHERE id = $1`,
    [sessionId],
  );
  return {
    summary: result.rows[0]?.summary ?? "",
    summaryMessageCount: Number(result.rows[0]?.summary_message_count ?? 0),
  };
}

/** Replace the rolling summary and the distilled fact list in one transaction. */
export async function saveMemoryState(input: {
  sessionId: string;
  summary: string;
  summaryMessageCount: number;
  facts: string[];
}): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE chat_sessions SET summary = $2, summary_message_count = $3, updated_at = NOW() WHERE id = $1`,
      [input.sessionId, input.summary, input.summaryMessageCount],
    );
    await client.query(`DELETE FROM chat_memories WHERE session_id = $1`, [input.sessionId]);
    for (const fact of input.facts) {
      await client.query(
        `INSERT INTO chat_memories (id, session_id, content) VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [randomUUID(), input.sessionId, fact],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
