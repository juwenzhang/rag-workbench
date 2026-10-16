.PHONY: up down logs test build typecheck reset-knowledge db-migrate db-generate lint verify
up:
	docker compose up --build -d

down:
	docker compose down

# Schema change workflow: edit apps/api/src/db/schema.ts, then `make db-generate`
# to write a reviewed SQL migration, then `make db-migrate` to apply it locally.
# Containers apply it automatically on start, under a Postgres advisory lock.
db-generate:
	pnpm --filter @rag/api db:generate

db-migrate:
	pnpm --filter @rag/api db:migrate

# Clean slate: drop every document, conversation, memory, workspace and all vectors,
# then restart the API so the collection is recreated with the right embedding size.
# Every document has to be uploaded again afterwards.
reset-knowledge:
	docker compose exec -T postgres psql -U rag -d rag_workbench -c \
		"TRUNCATE chat_memories, chat_messages, chat_sessions, documents, workspaces RESTART IDENTITY CASCADE;"
	@docker compose port qdrant 6333 >/dev/null 2>&1 && \
		curl -s -m 15 -X DELETE "http://localhost:6333/collections/$${QDRANT_COLLECTION:-rag_workbench}" >/dev/null || true
	- docker compose exec -T qdrant rm -rf /qdrant/storage/collections/$${QDRANT_COLLECTION:-rag_workbench}
	docker compose restart qdrant api worker
	@echo "Knowledge reset done. Re-open the UI and upload your documents again."

logs:
	docker compose logs -f api worker

test:
	pnpm test

build:
	pnpm build

typecheck:
	pnpm typecheck

lint:
	pnpm lint

verify:
	pnpm verify
