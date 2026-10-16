import { z } from "zod";
import type { LlmProvider, LlmSelection, ProviderMeta } from "./models.js";
import { llmProviderSchema, llmSelectionSchema, PROVIDERS, providerMeta } from "./models.js";

export type { LlmProvider, LlmSelection, ProviderMeta };
export { llmProviderSchema, llmSelectionSchema, PROVIDERS, providerMeta };

export const documentStatusSchema = z.enum(["queued", "indexing", "ready", "failed", "deleting", "delete_failed"]);

/** Granular indexing pipeline stage; `status` stays the coarse lifecycle state. */
export const indexStageSchema = z.enum(["queued", "chunking", "embedding", "ready", "failed"]);

export const workspaceSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  description: z.string(),
  /** Denormalised counters so the switcher can render without extra round-trips. */
  documentCount: z.number().int().nonnegative(),
  readyCount: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const createWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(200).default(""),
});

export const updateWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  description: z.string().trim().max(200).optional(),
});

export const documentRecordSchema = z.object({
  id: z.string().uuid(),
  /** Knowledge base this document belongs to; retrieval is scoped to it. */
  workspaceId: z.string().uuid(),
  filename: z.string(),
  mediaType: z.string(),
  byteSize: z.number().int().nonnegative(),
  status: documentStatusSchema,
  chunkCount: z.number().int().nonnegative(),
  errorMessage: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  indexStage: indexStageSchema,
  stageUpdatedAt: z.string(),
  chunkTotal: z.number().int().nonnegative(),
  chunkDone: z.number().int().nonnegative(),
  /** Embedding model that produced this document's vectors; null while unknown. */
  embeddingModel: z.string().nullable(),
  /** Width of the vector space, recorded alongside the model. */
  embeddingDim: z.number().int().nullable(),
  /**
   * Set by the documents list only: the vectors were built by a model other than
   * the active one, so retrieval excludes this document until it is re-indexed.
   */
  embeddingStale: z.boolean().optional(),
});

export const documentChunkSchema = z.object({
  chunkIndex: z.number().int().nonnegative(),
  content: z.string(),
  characters: z.number().int().nonnegative(),
});

/** Full parsed text plus the chunks that are actually searchable in the vector store. */
export const documentContentSchema = z.object({
  documentId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  filename: z.string(),
  mediaType: z.string(),
  status: documentStatusSchema,
  chunkCount: z.number().int().nonnegative(),
  text: z.string(),
  chunks: z.array(documentChunkSchema),
  chunksAvailable: z.boolean(),
});

export const uploadResponseSchema = z.object({
  document: documentRecordSchema,
  message: z.string(),
  /**
   * True when identical bytes already existed in this knowledge base: the upload
   * was skipped ("秒传") and `document` is the pre-existing row.
   */
  deduplicated: z.boolean().optional(),
  /**
   * True when the matched document was queued for re-embedding instead of being
   * reused as-is, because its vectors came from a different embedding model.
   */
  reindexed: z.boolean().optional(),
});

export const chatHistoryItemSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(12000),
});

export const chatRequestSchema = z.object({
  question: z.string().trim().min(1).max(4000),
  // Legacy client-side context. The API now keeps history server-side per session.
  history: z.array(chatHistoryItemSchema).max(12).default([]),
  /** Omit to start a new conversation; pass an existing id to continue it. */
  sessionId: z.string().uuid().optional(),
  /** Knowledge base used as the answer ground truth for this turn. */
  workspaceId: z.string().uuid().optional(),
  /**
   * Ask for Server-Sent Events instead of one JSON payload: the answer is pushed
   * token by token, and the last event carries the full envelope (sources, memory…).
   * Uses a body flag rather than content negotiation because the endpoint is a POST.
   */
  stream: z.boolean().optional(),
});

export const sourceSchema = z.object({
  documentId: z.string().uuid(),
  filename: z.string(),
  chunkIndex: z.number().int().nonnegative(),
  label: z.string(),
  excerpt: z.string(),
  /**
   * Set when the cited document has since been deleted. The answer keeps its
   * citation for the record, but the source can no longer be opened.
   */
  missing: z.boolean().optional(),
});

/** Durable fact distilled from earlier turns and replayed into every later prompt. */
export const memoryFactSchema = z.object({
  id: z.string().uuid(),
  content: z.string(),
  createdAt: z.string(),
});

/** Compressed rolling summary of the turns that already fell out of the short-term window. */
export const chatMemorySchema = z.object({
  summary: z.string(),
  facts: z.array(memoryFactSchema),
  /** True when this turn triggered a summarisation pass. */
  consolidated: z.boolean(),
  /** Messages replayed verbatim into the prompt (short-term window size). */
  windowSize: z.number().int().nonnegative(),
});

export const chatResponseSchema = z.object({
  answer: z.string(),
  sources: z.array(sourceSchema),
  retrievalCount: z.number().int().nonnegative(),
  requestId: z.string(),
  /** Two-stage retrieval outcome, surfaced so the UI can show what happened. */
  reranked: z.boolean(),
  rerankMode: z.string(),
  candidateCount: z.number().int().nonnegative(),
  /** Which model actually produced the answer, echoed back for display. */
  provider: llmProviderSchema,
  model: z.string(),
  /** Conversation this turn belongs to; the client should store it for the next turn. */
  sessionId: z.string().uuid(),
  /** Knowledge base this answer was grounded in. */
  workspaceId: z.string().uuid(),
  workspaceName: z.string(),
  /** Long-term memory state after the turn (compressed summary + durable facts). */
  memory: chatMemorySchema,
});

export const chatSessionSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  summary: z.string(),
  /** Knowledge base the conversation currently points at; can be switched per turn. */
  workspaceId: z.string().uuid().nullable(),
  workspaceName: z.string().nullable(),
  messageCount: z.number().int().nonnegative(),
  memoryCount: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastMessageAt: z.string().nullable(),
});

/** One persisted chat turn, including the retrieval metadata of assistant answers. */
export const storedChatMessageSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  /** Knowledge base this turn was grounded in (null for legacy rows). */
  workspaceId: z.string().uuid().nullable(),
  workspaceName: z.string().nullable(),
  sources: z.array(sourceSchema),
  retrievalCount: z.number().int().nonnegative().nullable(),
  reranked: z.boolean().nullable(),
  rerankMode: z.string().nullable(),
  candidateCount: z.number().int().nonnegative().nullable(),
  /** Which model produced this answer (null for user turns). */
  provider: z.string().nullable(),
  model: z.string().nullable(),
  createdAt: z.string(),
});

export const sessionDetailSchema = z.object({
  session: chatSessionSchema,
  messages: z.array(storedChatMessageSchema),
  memory: z.object({ summary: z.string(), facts: z.array(memoryFactSchema) }),
});

export const createSessionSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  /** Knowledge base the new conversation should answer from. */
  workspaceId: z.string().uuid().optional(),
});

/** Renaming and re-pointing a conversation at another knowledge base share this payload. */
export const updateSessionSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  workspaceId: z.string().uuid().nullable().optional(),
});

export const healthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  services: z.record(z.string(), z.enum(["ok", "error"])),
});

export const apiErrorSchema = z.object({
  error: z.string(),
  message: z.string(),
  requestId: z.string().optional(),
});

export type Workspace = z.infer<typeof workspaceSchema>;
export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;
export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceSchema>;
export type DocumentStatus = z.infer<typeof documentStatusSchema>;
export type IndexStage = z.infer<typeof indexStageSchema>;
export type DocumentRecord = z.infer<typeof documentRecordSchema>;
export type DocumentChunk = z.infer<typeof documentChunkSchema>;
export type DocumentContent = z.infer<typeof documentContentSchema>;
export type UploadResponse = z.infer<typeof uploadResponseSchema>;
export type ChatHistoryItem = z.infer<typeof chatHistoryItemSchema>;
export type ChatRequest = z.infer<typeof chatRequestSchema>;
export type ChatSource = z.infer<typeof sourceSchema>;
export type ChatResponse = z.infer<typeof chatResponseSchema>;
export type ChatSession = z.infer<typeof chatSessionSchema>;
export type StoredChatMessage = z.infer<typeof storedChatMessageSchema>;
export type MemoryFact = z.infer<typeof memoryFactSchema>;
export type ChatMemory = z.infer<typeof chatMemorySchema>;
export type SessionDetail = z.infer<typeof sessionDetailSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;
export type ApiError = z.infer<typeof apiErrorSchema>;
