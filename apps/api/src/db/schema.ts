import { desc, sql } from "drizzle-orm";
import { bigint, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/**
 * Single source of truth for the physical schema. Everything the runtime needs
 * used to live as hand-written DDL inside `pool.ts`; drizzle-kit now generates
 * reviewed SQL migrations from these declarations instead.
 *
 * Deliberately plain: no relations(), no implied ownership graph. The raw SQL
 * that drizzle-kit cannot express (CTEs, `FOR UPDATE SKIP LOCKED`, partial
 * indexes) stays in migrations and `db.execute(sql`...`)` call sites.
 */

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid("id").primaryKey(),
    // Anonymous browser identity until real auth exists.
    owner: text("owner").notNull().default(""),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    ...timestamps,
  },
  (table) => [uniqueIndex("workspaces_owner_name_idx").on(table.owner, table.name)],
);

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    mediaType: text("media_type").notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    status: text("status").notNull().default("queued"),
    chunkCount: integer("chunk_count").notNull().default(0),
    attemptCount: integer("attempt_count").notNull().default(0),
    errorMessage: text("error_message"),
    ...timestamps,
    indexStage: text("index_stage").notNull().default("queued"),
    indexStageAt: timestamp("index_stage_at", { withTimezone: true }).notNull().defaultNow(),
    chunkTotal: integer("chunk_total").notNull().default(0),
    chunkDone: integer("chunk_done").notNull().default(0),
    /**
     * SHA-256 of the raw uploaded bytes. Lets an identical file be recognised
     * before any parsing happens, so re-uploads are answered instantly ("秒传")
     * instead of being parsed, chunked and embedded a second time.
     */
    contentHash: text("content_hash"),
    /**
     * SHA-256 of the normalised parsed text. This is the dedup key that can
     * actually match everything: raw bytes are never retained, so documents
     * uploaded before hashing existed can only be recognised by their text.
     */
    textHash: text("text_hash"),
    /**
     * Embedding model that produced this document's vectors. Vectors from two
     * different models live in different spaces and cannot be compared, so this
     * is what makes a model switch detectable: it tells retrieval which points
     * are still valid, and which documents need re-embedding.
     */
    embeddingModel: text("embedding_model"),
    /** Vector width the model produced; the second half of the space identity. */
    embeddingDim: integer("embedding_dim"),
  },
  (table) => [
    index("documents_status_created_idx").on(table.status, table.createdAt),
    index("documents_index_stage_idx").on(table.indexStage),
    index("documents_workspace_status_idx").on(table.workspaceId, table.status),
    // Dedup lookups: exact bytes, or identical parsed text.
    index("documents_workspace_content_hash_idx").on(table.workspaceId, table.contentHash),
    index("documents_workspace_text_hash_idx").on(table.workspaceId, table.textHash),
    check("documents_byte_size_check", sql`${table.byteSize} >= 0`),
    check("documents_chunk_count_check", sql`${table.chunkCount} >= 0`),
    check("documents_attempt_count_check", sql`${table.attemptCount} >= 0`),
    check("documents_chunk_total_check", sql`${table.chunkTotal} >= 0`),
    check("documents_chunk_done_check", sql`${table.chunkDone} >= 0`),
    check(
      "documents_status_check",
      sql`${table.status} in ('queued', 'indexing', 'ready', 'failed', 'deleting', 'delete_failed')`,
    ),
  ],
);

/**
 * Extracted text lives in its own table. Every status transition during indexing
 * rewrites a `documents` row; keeping megabytes of text out of it means those
 * updates never touch TOAST, so autovacuum and backups stay cheap.
 */
export const documentContents = pgTable("document_contents", {
  documentId: uuid("document_id")
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),
  content: text("content").notNull(),
});

export const chatSessions = pgTable(
  "chat_sessions",
  {
    id: uuid("id").primaryKey(),
    title: text("title").notNull().default("新的对话"),
    summary: text("summary").notNull().default(""),
    summaryMessageCount: integer("summary_message_count").notNull().default(0),
    owner: text("owner").notNull().default(""),
    // Knowledge base the conversation currently points at; moves with each turn.
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (table) => [
    index("chat_sessions_owner_idx").on(table.owner),
    // Lets the sidebar list resolve its top-N ordering straight from the index,
    // so per-session aggregates only run for the rows actually returned.
    index("chat_sessions_owner_updated_idx").on(table.owner, desc(table.updatedAt)),
    index("chat_sessions_workspace_idx").on(table.workspaceId),
    check("chat_sessions_summary_message_count_check", sql`${table.summaryMessageCount} >= 0`),
  ],
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => chatSessions.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    content: text("content").notNull(),
    sources: jsonb("sources").notNull().default(sql`'[]'::jsonb`),
    meta: jsonb("meta").notNull().default(sql`'{}'::jsonb`),
    // Which knowledge base actually grounded this turn (history stays truthful after a switch).
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("chat_messages_session_created_idx").on(table.sessionId, table.createdAt),
    check("chat_messages_role_check", sql`${table.role} in ('user', 'assistant')`),
  ],
);

export const chatMemories = pgTable(
  "chat_memories",
  {
    id: uuid("id").primaryKey(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => chatSessions.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("chat_memories_session_idx").on(table.sessionId)],
);

/**
 * One row per request — later, one row per LangGraph `graph.invoke()`.
 *
 * The `node`/`kind` vocabulary below is deliberately the same one LangGraph uses,
 * so the D-stage migration fills these tables in instead of replacing them.
 */
export const traceRuns = pgTable(
  "trace_runs",
  {
    id: uuid("id").primaryKey(),
    traceId: text("trace_id").notNull(),
    kind: text("kind").notNull(),
    owner: text("owner").notNull().default(""),
    sessionId: uuid("session_id"),
    workspaceId: uuid("workspace_id"),
    question: text("question").notNull().default(""),
    answer: text("answer").notNull().default(""),
    status: text("status").notNull().default("ok"),
    error: text("error"),
    latencyMs: integer("latency_ms").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("trace_runs_owner_created_idx").on(table.owner, desc(table.createdAt)),
    index("trace_runs_session_idx").on(table.sessionId),
  ],
);

/** Each step is a node, a tool call, or an external dependency call. */
export const traceSteps = pgTable(
  "trace_steps",
  {
    id: uuid("id").primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => traceRuns.id, { onDelete: "cascade" }),
    // Reserved for nested spans: a tool call inside a node.
    parentId: uuid("parent_id"),
    node: text("node").notNull(),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    summary: text("summary").notNull().default(""),
    inputPreview: text("input_preview"),
    outputPreview: text("output_preview"),
    latencyMs: integer("latency_ms"),
    metadata: jsonb("metadata").notNull().default({}),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [index("trace_steps_run_idx").on(table.runId, table.startedAt)],
);

/** Human ground truth for answer quality, which retrieval metrics cannot give. */
export const answerFeedback = pgTable(
  "answer_feedback",
  {
    id: uuid("id").primaryKey(),
    owner: text("owner").notNull().default(""),
    sessionId: uuid("session_id"),
    workspaceId: uuid("workspace_id"),
    messageId: uuid("message_id"),
    question: text("question").notNull().default(""),
    rating: text("rating").notNull(),
    comment: text("comment"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("answer_feedback_owner_created_idx").on(table.owner, desc(table.createdAt)),
    index("answer_feedback_rating_idx").on(table.rating, table.createdAt),
  ],
);

export const schema = {
  workspaces,
  documents,
  documentContents,
  chatSessions,
  chatMessages,
  chatMemories,
  traceRuns,
  traceSteps,
  answerFeedback,
};

export type WorkspaceRow = typeof workspaces.$inferSelect;
export type DocumentRow = typeof documents.$inferSelect;
export type ChatSessionRow = typeof chatSessions.$inferSelect;
export type ChatMessageRow = typeof chatMessages.$inferSelect;
export type ChatMemoryRow = typeof chatMemories.$inferSelect;
