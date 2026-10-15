# Knowledge Studio — RAG Workbench

A Docker-first, pnpm monorepo learning project for an end-to-end RAG application. The UI uploads knowledge documents and chats with the indexed corpus. DeepSeek is used for generation; Ollama runs the embedding model locally; Qdrant stores vectors; PostgreSQL stores document metadata and a durable indexing queue.

> This is a local-learning MVP, not a multi-tenant production deployment. It deliberately has no authentication, tenant authorization, antivirus scanning, or external upload isolation. Do not expose it to the public internet without adding those controls.

## Features

- **Monorepo:** pnpm workspace with `apps/web`, `apps/api`, and `packages/contracts`.
- **Frontend:** React + Vite + TypeScript; document management, background indexing status, chat panel, cited source excerpts, loading/error states.
- **API:** Fastify + TypeScript; upload, list, retry, delete, chat, and health endpoints.
- **Online indexing pipeline:** upload → extract text → PostgreSQL queue → worker → LangChain recursive text splitter → Ollama embeddings → Qdrant.
- **Parser adapter registry:** `.txt`, `.md`, `.markdown`, `.pdf`, `.docx` are handled by format-specific adapters behind one `DocumentParser` contract.
- **RAG:** two-stage retrieval — dense recall of `RETRIEVAL_CANDIDATE_K` candidates, then a reranker (`heuristic` fusion of vector score + lexical overlap, or `llm` grading via DeepSeek) that trims to `RETRIEVAL_TOP_K`; LCEL prompt-model-parser generation chain, short chat history, source metadata returned to UI.
- **Document viewer:** read-only preview of the parsed text and of the chunk texts actually stored in Qdrant, with chunk filtering.
- **Indexing pipeline visualization:** each document reports a stage (`queued → chunking → embedding → ready`) plus chunk progress, rendered live in the UI.
- **Operations:** Docker Compose services for web, API, indexing worker, PostgreSQL, Qdrant, and Ollama. Named volumes persist database/vector/model data.
- **Reliability basics:** bounded upload size, explicit parser allow-list, queued/indexing/ready/failed/deleting/delete-failed states, manual requeue for failed indexing jobs, deterministic point IDs for upserts, cleanup after a partial indexing error, ready-state filter on chat retrieval, basic JSON application logs.
- **Tests:** parser registry, chunking metadata, and shared request-contract unit tests.

## Architecture

```text
Browser (React/Vite, Nginx)
  ├── POST /api/documents/upload
  │      └── Fastify API → parse file → PostgreSQL(status=queued)
  │                                  └── Index Worker polls with SKIP LOCKED
  │                                        → chunk → Ollama Embeddings → Qdrant
  ├── GET /api/documents  ← PostgreSQL states/counts + pipeline stage
  ├── GET /api/documents/:id/content  ← parsed text + searchable chunks
  └── POST /api/chat
         → query embedding (Ollama) → Qdrant recall (candidates)
         → reranker (heuristic | llm) → top-K chunks
         → format context + source labels → DeepSeek Chat Model
         → answer + retrieved source metadata + rerank summary
```

- **PostgreSQL** contains the extracted source text and the durable indexing work state. Keeping source text allows a failed job to be retried without re-uploading.
- **Qdrant** contains LangChain document payloads, deterministic UUID point IDs, and metadata such as `documentId`, filename, and chunk index.
- **Ollama** only hosts embeddings in this project. It does not generate chat answers.
- **DeepSeek** is a hosted chat model and needs `DEEPSEEK_API_KEY`.

## Quick start with Docker Compose

Requirements: Docker Engine/Desktop with Compose v2, a network connection for pulling containers/models, and a valid DeepSeek API key for chat.

```bash
cp .env.example .env
# edit .env and set DEEPSEEK_API_KEY
# optional: set POSTGRES_PASSWORD to a non-demo password

docker compose up --build
```

The first run pulls `qwen3-embedding:0.6b` into the Ollama volume. This is a multilingual embedding model and may take time to download. The service starts after `ollama-init` finishes downloading it.

Open:

- Web UI: <http://localhost:8080>
- API health: <http://localhost:3001/api/health>
- Qdrant dashboard/API: <http://localhost:6333/dashboard>
- Ollama API: <http://localhost:11434>
- PostgreSQL: `localhost:5432` (development port; set `POSTGRES_PORT` to change it)

Useful commands:

```bash
docker compose ps
docker compose logs -f api worker
docker compose logs -f ollama ollama-init
docker compose down
# This deletes persistent database, vectors, and model weights — use carefully:
docker compose down -v
```

## Local development (without containers)

You need Node.js 22+, pnpm 10+, PostgreSQL, Qdrant, Ollama, and the selected Ollama embedding model available. For local dev, update `.env` service URLs to `localhost` as appropriate.

```bash
corepack enable
pnpm install
ollama pull qwen3-embedding:0.6b
pnpm dev
```

The Vite dev server runs at <http://localhost:5173> and proxies `/api` to `http://localhost:3001`. The API and web can also be started separately with `pnpm --filter @rag/api dev` and `pnpm --filter @rag/web dev`.

## Indexing pipeline

Uploading writes the document row first (durable truth), then hands a job to Redis:

```text
POST /api/documents/upload
  └─ parse → INSERT documents + document_contents (one transaction)
       └─ enqueue job {documentId, workspaceId}  →  Redis (BullMQ)
            └─ Worker (concurrency INDEX_CONCURRENCY)
                 ├─ claim row (queued|indexing → indexing)
                 ├─ chunk → embed (Ollama) → upsert (Qdrant)
                 └─ ready / failed
```

Redis schedules **when** work happens; Postgres records **what** exists and **where** it got to. Neither alone can lose work:

| Failure | What happens |
|---|---|
| Worker is killed mid-index | BullMQ reclaims the stalled job; the row is `indexing`, so the retry re-claims it instead of skipping |
| Worker down during upload | Jobs stay in Redis (AOF, `noeviction`); the next start enqueues and processes them |
| Redis unreachable | The row is already committed; a periodic sweep re-enqueues idle rows with no in-flight job |
| Embedding/model error | Exponential backoff retry up to `INDEX_ATTEMPTS`, then the document is marked `failed` with the reason |

```bash
docker compose logs -f worker   # job_started / job_completed / job_failed / recovered
curl localhost:8080/api/health  # services.index_queue + queue backlog counters
```

### Queue dashboard

Set `ADMIN_API_TOKEN` and the Bull Board mounts at `/admin/queues` (Basic Auth, user `admin`, password = token). It lists waiting/active/completed/failed jobs with their payloads and failure reasons, and can retry or purge individual jobs. **With no token the route is not mounted at all.**

### Scaling workers out

```bash
docker compose up -d --scale worker=2 worker
```

Two safeguards make replicas safe to run:

- **Sweeper leader lock** — only the replica holding a Redis lease may re-queue orphaned rows, so one worker can never cancel another's freshly queued job.
- **Broker ownership check** — a row is re-queued only when no job owns it (`active`/`waiting`/`delayed`). Anything else looks busy and is left alone.
- **Shared rate limit** — `INDEX_RATE_MAX` per `INDEX_RATE_DURATION_MS` is enforced through Redis, so extra replicas raise throughput only inside that budget and cannot flatten Ollama or Qdrant.

## Observability

Three pillars, each answering a different question.

### Traces — what happened on this one request

Every chat turn records a run and its steps in `trace_runs` / `trace_steps`, written fire-and-forget so a request never waits for (or fails on) its own trace.

```
trace_runs  →  kind, owner, session, workspace, latency, status, error
trace_steps →  node | kind | name | summary | latency | input/output preview | metadata
```

The vocabulary is LangGraph's: `node` holds `retrieve`/`rerank`/`generate` today and will hold graph node names after the agent migration lands, with `parent_id` carrying nested tool calls. The tables and the panel do not change shape.

### Metrics — is the system healthy

`GET /metrics` exposes Prometheus metrics from **both** processes: the API on `3001` and the worker on `3002` (the worker owns indexing metrics and serves no traffic, so it needs a target of its own).

```bash
docker compose up -d prometheus grafana
# Prometheus  → http://localhost:9090
# Grafana     → http://localhost:3000  (admin / GRAFANA_ADMIN_PASSWORD, pre-provisioned dashboard)
```

Eight alerts are preloaded in `infra/prometheus/alerts.yml`:

| Alert | Fires when |
|---|---|
| `ServiceDown` | API or worker stops being scraped for 2m |
| `ChatSlowP95` | chat p95 > 30s for 10m |
| `ChatErrorRate` | > 10% of turns fail for 5m |
| `IndexQueueBacklog` | > 25 jobs waiting for 10m |
| `IndexJobsFailing` | > 3 indexing failures in 15m |
| `DbPoolSaturated` | pool utilisation > 90% for 5m |
| `EventLoopBlocked` | event loop lag > 0.5s for 5m |
| `CacheNotHitting` | embedding hit ratio < 5% while receiving traffic |

Default Node metrics (event loop lag, GC, memory) are collected too — the two signals that matter most for a Node service and the two nobody adds.

### Analytics — is the product any good

`GET /api/insights?days=7` derives answer-quality metrics from data the app already records, with **no extra client instrumentation**:

- **Citation rate** — answers with no cited source. These are precisely the questions telling you which document to upload next.
- **Per-stage latency** from trace steps, so you can see whether time goes to retrieval or generation.
- **Most-cited documents**, from the sources stored on each answer.
- **👍/👎 satisfaction**, from `POST /api/feedback`. `GET /api/feedback?rating=down` returns the rejected answers ranked — that is the work list.

## Caching

Three independent layers, all disabled together with `CACHE_ENABLED=false`. Every layer records hits/misses, exposed at `GET /api/health` under `cache`.

| Layer | Key | Skips when hit |
|---|---|---|
| Embeddings | `rag:emb:<model>:<sha256(text)>` | The Ollama call. Vectors are stored as raw float32 (~4 KB for 1024 dims, not ~25 KB of JSON) |
| Answers | `rag:cache:answer:<hash of question + model + workspace + history + memory + retrieval settings>` | The entire retrieval + LLM chain |
| Lists | `rag:cache:list:{workspaces,sessions}:<owner>` | The DB round-trips behind the sidebar |

Two rules keep it honest:

- **Answers are cached only in `professional` tone** (temperature 0). The playful tone samples at 0.4, so caching it would freeze one particular phrasing forever.
- **Cache keys are exhaustive.** Anything that can change the answer — provider, model, rerank mode, retrieval depth, the short-term window and the long-term-memory summary — is hashed into the key.

Embedding keys carry the model name, so switching embedding models can never reuse vectors from a different vector space. List caches are invalidated by exact `DEL` (no key scanning) on the write paths that change them.

## Database schema and migrations

The schema is declared once, in TypeScript, and SQL migrations are generated from it:

| Location | Role |
|---|---|
| `apps/api/src/db/schema.ts` | The tables: `workspaces`, `documents`, `document_contents`, `chat_sessions`, `chat_messages`, `chat_memories` |
| `apps/api/drizzle/` | Generated, reviewable SQL migrations (`0000_baseline.sql` records the pre-existing schema) |
| `apps/api/src/db/migrate.ts` | Applies pending migrations at process start under a Postgres advisory lock |

```bash
# 1. edit src/db/schema.ts
make db-generate   # writes drizzle/<n>_<name>.sql — review it before applying
make db-migrate    # apply locally
```

The API and the worker both run migrations on boot. Because they start together, the run is guarded by `pg_advisory_lock`: one process migrates, the other waits and then finds nothing left to do. In production, prefer `make db-migrate` as an explicit step.

Raw PostgreSQL stays available through `db.execute(sql\`...\`)` for the queries Drizzle cannot express well — the `FOR UPDATE SKIP LOCKED` job claim, CTE updates, and JSONB-specific work.

## Run checks

```bash
pnpm verify        # typecheck + unit tests + lint (the full gate)
pnpm typecheck     # TypeScript, no emit
pnpm test          # offline unit tests
pnpm build         # contracts, API, web
```

Tests are offline unit tests. They do not require an API key, PostgreSQL, Qdrant, or Ollama. For a real integration check, upload a small Markdown file through the UI and wait until its status is `ready`, then ask a question answerable from that file.

## Code style and linting

Two tools, each owning one language surface, so they never fight over the same file:

| Tool | Scope | Config |
|---|---|---|
| [Biome](https://biomejs.dev) | TypeScript / TSX / JS / JSON — lint **and** format (replaces ESLint + Prettier) | `biome.json` |
| [Stylelint](https://stylelint.io) with `stylelint-config-standard` | CSS under `apps/web/src/styles/` | `.stylelintrc.json`, plus `.editorconfig` |

```bash
pnpm lint          # biome check . && stylelint
pnpm lint:fix      # apply every safe fix automatically
pnpm format        # format without linting
pnpm format:check  # format check only
```

Editor integration: install the `biomejs.biome` and `stylelint.vscode-stylelint` extensions (recommended in `.vscode/extensions.json`); save actions are already wired in `.vscode/settings.json`.

Conventions worth knowing:

- **2-space indent, LF, trailing commas, double quotes, semicolons, 120 columns.**
- Objective correctness rules are errors; UI-facing accessibility rules that would force a markup rewrite (`noStaticElementInteractions`, `useKeyWithClickEvents`, `useSemanticElements`) are warnings, listed below as follow-ups.
- CSS keeps its compact single-rule-per-line layout, so Stylelint's one-declaration-per-line and empty-line-before rules are intentionally disabled; the multi-line formatting itself is enforced by Stylelint `--fix`.

## API endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Check Postgres, Qdrant, Ollama, and DeepSeek configuration |
| `GET` | `/api/workspaces` | List knowledge bases owned by this visitor (creates a default one if needed) |
| `POST` | `/api/workspaces` | Create a knowledge base |
| `PATCH` | `/api/workspaces/:id` | Rename a knowledge base |
| `DELETE` | `/api/workspaces/:id` | Delete a knowledge base, its documents and their vectors |
| `GET` | `/api/documents` | List document status, chunk counts, and indexing stage (never returns extracted content) |
| `GET` | `/api/documents/:id/content` | Parsed text plus the chunk texts stored in Qdrant (read-only preview) |
| `POST` | `/api/documents/upload` | Multipart upload; response `202` after durable queuing |
| `POST` | `/api/documents/:id/retry` | Requeue a failed index job |
| `DELETE` | `/api/documents/:id` | Delete a document and its Qdrant vectors |
| `POST` | `/api/chat` | Retrieve ready chunks and generate an answer with cited source labels |

Document, session and chat endpoints are scoped to one knowledge base. The client selects it with the `x-workspace-id` header (or the `workspaceId` body field on `POST /api/chat`); when it is missing the server falls back to the visitor's first knowledge base. A conversation can be re-pointed at another base with `PATCH /api/sessions/:id` while keeping its history; each stored message remembers the base it was grounded in.

`POST /api/documents/upload` accepts one file field named `file`. Accepted extensions: PDF, TXT, Markdown, DOCX. The default upload limit is 20 MiB. Unsupported formats return `415`; extracted empty content returns `422`; oversized uploads return `413`.

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `DEEPSEEK_API_KEY` | empty | Required for chat generation |
| `DEEPSEEK_MODEL` | `deepseek-chat` | DeepSeek chat model ID; configure to a model available to your key |
| `OLLAMA_EMBEDDING_MODEL` | `qwen3-embedding:0.6b` | Embedding model pulled by the init container |
| `CHUNK_SIZE` | `900` | Text splitter target character length, not token count |
| `CHUNK_OVERLAP` | `150` | Neighboring chunk overlap; must be smaller than chunk size |
| `INDEX_BATCH_SIZE` | `32` | Number of chunks embedded/upserted per worker batch |
| `RETRIEVAL_TOP_K` | `5` | Final number of ready document chunks to feed into the answer context |
| `RETRIEVAL_CANDIDATE_K` | `20` | Stage-1 dense recall size before reranking |
| `RERANKER_MODE` | `heuristic` | `off` (vector order), `heuristic` (vector + lexical fusion, redundancy penalty), or `llm` (DeepSeek grades candidates; falls back to heuristic) |
| `UPLOAD_MAX_BYTES` | `20971520` | Upload limit in bytes |
| `REDIS_URL` | `redis://localhost:6379` | Job broker for the index queue (BullMQ) |
| `INDEX_CONCURRENCY` | `2` | Documents indexed in parallel per worker |
| `INDEX_ATTEMPTS` | `3` | Attempts per job before the document is marked failed |
| `INDEX_BACKOFF_MS` | `5000` | Exponential backoff base between attempts |
| `INDEX_RATE_MAX` / `INDEX_RATE_DURATION_MS` | `10` / `60000` | Jobs per window across **all** replicas; protects Ollama and Qdrant |
| `ADMIN_API_TOKEN` | empty | Enables `/admin/queues` (Bull Board). Unset means the route does not exist |
| `CACHE_ENABLED` | `true` | Master switch for all three cache layers |
| `EMBEDDING_CACHE_TTL_MS` | `604800000` (7d) | Embeddings are stable, so they can live long |
| `ANSWER_CACHE_TTL_MS` | `900000` (15m) | Answers can go stale as the knowledge base changes |
| `LIST_CACHE_TTL_MS` | `15000` | Sidebar lists; also invalidated on every write |
| `DB_POOL_MAX` | `10` (worker `3`) | Connections per process. Budget globally: replicas x `DB_POOL_MAX` must stay well under Postgres `max_connections` |
| `DB_STATEMENT_TIMEOUT_MS` | `30000` | Per-connection `statement_timeout`; a runaway query can no longer hold a connection forever |
| `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` | `60000` | Kills connections abandoned inside a transaction |
| `DB_LOCK_TIMEOUT_MS` | `15000` | Upper bound for waiting on a row/table lock |
| `DB_IDLE_TIMEOUT_MS` / `DB_CONNECT_TIMEOUT_MS` | `30000` / `5000` | Pool reclaim and connection wait limits |

The Qdrant collection dimension is discovered from the selected Ollama embedding model when the collection is first created. **Do not change the embedding model for an existing collection without rebuilding/re-indexing the collection**; vectors from different embedding spaces are not interchangeable.

## Known MVP limitations / security notes

- No user authentication, tenant boundaries, OAuth, or per-document ACLs. Current metadata is source attribution, not an authorization system.
- The indexing queue is durable, but it is a single-worker implementation. On startup it recovers stale `indexing` rows older than 10 minutes.
- The UI sends non-streaming chat requests. Sources show the chunks retrieved for the answer; citation correctness still requires evaluation rather than trusting model-generated labels alone.
- Retrieval mixes dense vector recall with a lightweight reranker, but there is no trained cross-encoder, hybrid BM25 index, evaluation corpus, OCR, spreadsheet parsing, URL ingestion, or streaming token response. The `llm` rerank mode adds latency and cost per question.
- PDF parsing is text extraction only; scanned-image PDFs need OCR, which is intentionally not included.
- The model output is not automatically guaranteed to be grounded in citations. The prompt asks for source labels and the UI exposes retrieved sources, but this is not a formal factual-entailment verifier.
- The chat route uses local history sent by the browser; there is no server-side user/session store.
- For public deployment add authentication/authorization, tenant-aware Qdrant filters, rate limits, CSRF/origin controls, malicious-file scanning, audit trails, encrypted secrets, retention policies, and resource limits.
- Accessibility follow-ups surfaced as Biome warnings: the dialog backdrops (`Modal`, `MemoryPanel`, `DocumentViewer`, `SourceDrawer`) close on click but are not reachable via keyboard and should become real buttons with an accessible label.

## File structure

```text
apps/
  api/
    src/config/        environment validation
    src/db/            PostgreSQL schema and document queries
    src/documents/     parser interface + text/PDF/DOCX adapters
    src/rag/           chunking, reranker, Qdrant/Ollama setup, indexing job worker
    src/routes/        document, chat, and health API routes
    src/worker/        persistent indexing queue consumer
    test/              offline unit tests (parsers, chunking, reranker, contracts)
  web/
    src/components/    sidebar, document list, pipeline, viewer, chat, drawer
    src/lib/           API client, formatting, pipeline helpers
    src/               App composition, types, styles
packages/
  contracts/src/       shared Zod schemas / API contracts
infra/nginx/           production SPA + API reverse proxy
```
