import { existsSync } from "node:fs";
import { resolve } from "node:path";
import dotenv from "dotenv";
import { z } from "zod";

// The API may be launched from the monorepo root or from apps/api. Find the
// root .env in both cases; in containers, Compose supplies environment variables.
const envFile = [
  resolve(process.cwd(), ".env"),
  resolve(process.cwd(), "../../.env"),
  resolve(process.cwd(), "../.env"),
].find((candidate) => existsSync(candidate));
if (envFile) dotenv.config({ path: envFile });

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_URL: z.string().default("postgres://rag:rag_dev_password@localhost:5432/rag_workbench"),
  // Connection budget. Budget globally: replicas x max must stay well under
  // Postgres max_connections (default 100) once every process is running.
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(5_000),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
  // Server-side circuit breakers, applied per connection. Without them a single
  // blocked query can hold a connection forever and starve every other request.
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).max(600_000).default(30_000),
  DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: z.coerce.number().int().min(0).max(600_000).default(60_000),
  DB_LOCK_TIMEOUT_MS: z.coerce.number().int().min(0).max(120_000).default(15_000),
  QDRANT_URL: z.string().url().default("http://localhost:6333"),
  QDRANT_COLLECTION: z.string().min(1).default("rag_workbench"),
  OLLAMA_BASE_URL: z.string().url().default("http://localhost:11434"),
  OLLAMA_EMBEDDING_MODEL: z.string().min(1).default("qwen3-embedding:0.6b"),
  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_MODEL: z.string().min(1).default("deepseek-chat"),
  UPLOAD_MAX_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(20 * 1024 * 1024),
  CHUNK_SIZE: z.coerce.number().int().min(100).max(4000).default(900),
  CHUNK_OVERLAP: z.coerce.number().int().min(0).max(1000).default(150),
  INDEX_BATCH_SIZE: z.coerce.number().int().min(1).max(128).default(32),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  /**
   * Optional dedicated Redis for the cache. Unset means it shares the broker.
   * In deployment it points at its own instance: the broker runs `noeviction`
   * to protect queued jobs, so letting the cache grow there would eventually
   * make Redis refuse writes and take the queue down with it.
   */
  CACHE_REDIS_URL: z.string().optional(),
  // How many documents one worker indexes at the same time.
  INDEX_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  INDEX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  INDEX_BACKOFF_MS: z.coerce.number().int().min(500).max(120_000).default(5_000),
  // Rate limit shared by every worker through Redis: dropping a hundred files at
  // once must not flatten Ollama/Qdrant, just make the queue longer.
  INDEX_RATE_MAX: z.coerce.number().int().min(1).max(500).default(10),
  INDEX_RATE_DURATION_MS: z.coerce.number().int().min(1_000).max(600_000).default(60_000),
  // Ops surface. Without a token set, the Bull Board route is not mounted at all.
  ADMIN_API_TOKEN: z.string().min(8).optional(),
  // Worker scrape target. It has no request traffic, only metrics to expose.
  WORKER_METRICS_PORT: z.coerce.number().int().positive().default(3002),
  CACHE_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  // Cache keys carry the model name, so switching models cannot reuse old vectors.
  EMBEDDING_CACHE_TTL_MS: z.coerce
    .number()
    .int()
    .min(0)
    .max(30 * 24 * 3600_000)
    .default(7 * 24 * 3600_000),
  ANSWER_CACHE_TTL_MS: z.coerce
    .number()
    .int()
    .min(0)
    .max(24 * 3600_000)
    .default(15 * 60_000),
  LIST_CACHE_TTL_MS: z.coerce.number().int().min(0).max(300_000).default(15_000),
  RETRIEVAL_TOP_K: z.coerce.number().int().min(1).max(12).default(5),
  // Stage 1 of retrieval: how many candidates to recall before reranking.
  RETRIEVAL_CANDIDATE_K: z.coerce.number().int().min(2).max(50).default(20),
  RERANKER_MODE: z.enum(["off", "heuristic", "llm"]).default("heuristic"),
  // Short-term memory: verbatim turns replayed into the prompt.
  SHORT_TERM_WINDOW: z.coerce.number().int().min(2).max(40).default(12),
  // Long-term memory: summarise once this many new turns have accumulated.
  MEMORY_INTERVAL: z.coerce.number().int().min(2).max(50).default(8),
  MEMORY_MAX_FACTS: z.coerce.number().int().min(0).max(60).default(12),
  CHAT_TONE: z.enum(["playful", "professional"]).default("playful"),
  LOG_LEVEL: z.string().default("info"),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  throw new Error(`Invalid environment configuration: ${parsed.error.message}`);
}

export const env = parsed.data;
