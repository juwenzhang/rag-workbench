# Architecture notes

## Runtime boundaries

- The **API** validates requests, extracts uploaded files through a parser adapter, persists extracted text and status, and returns a job ID/document record without waiting for embeddings.
- The **PostgreSQL queue** is durable. `FOR UPDATE SKIP LOCKED` lets one worker claim a queued record atomically.
- The **index worker** applies the LangChain text splitter, batches chunks into Ollama embedding requests, and writes the resulting documents to Qdrant.
- A document changes to `ready` only after all chunk batches have been inserted. If indexing fails, its partial Qdrant points are removed where possible and the document is marked `failed`.
- The **chat API** only selects chunks whose `documentId` currently has `status = 'ready'` in PostgreSQL. This prevents partially indexed or deleting documents from being used in answers.

## Why Postgres and Qdrant both exist

PostgreSQL is the source of truth for document status, extracted source text, queue attempts, and errors. Qdrant is a derived semantic index. A Qdrant point includes `documentId`, `filename`, `chunkIndex`, `mediaType`, and `uploadedAt` metadata, but Qdrant does not own the document's lifecycle state.

## Indexing idempotency and cleanup

The LangChain Qdrant adapter does not expose top-level `Document` IDs consistently across versions. Before (re)indexing one document, the worker deletes prior points by `metadata.documentId`, then writes new chunks with explicit document and chunk metadata. If a batch fails after partial writes, the worker removes all points for that document before marking it failed. The `ready` state is never assigned before the complete indexing operation succeeds.

This uses a single worker process by default. If scaling to multiple workers, add lease tokens/heartbeats and more formal transactional coordination around document deletion and indexing.

## Trust boundaries

- Uploaded documents are untrusted data. The prompt says to treat retrieved passages as data, not executable instructions, but prompt text alone is not a security boundary.
- This learning workspace does not implement users, tenants, or ACLs. Do not expose it to multiple users without authenticated ownership and a trusted document-authorization filter at retrieval time.
- The model can return wrong answers even when the schema and citations are well-formed. Source labels only map to retrieved passages; they do not prove entailment.
- Logs intentionally do not store full user messages, extracted content, prompts, or embedding vectors by default.
