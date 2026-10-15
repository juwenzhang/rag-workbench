import { OllamaEmbeddings } from "@langchain/ollama";
import { QdrantVectorStore } from "@langchain/qdrant";
import { QdrantClient } from "@qdrant/js-client-rest";
import { CachedEmbeddings } from "../cache/embeddings.js";
import { env } from "../config/env.js";

const ollamaEmbeddings = new OllamaEmbeddings({
  model: env.OLLAMA_EMBEDDING_MODEL,
  baseUrl: env.OLLAMA_BASE_URL,
});

/**
 * Every query and every chunk goes through Redis first. Repeated questions — which
 * are common in a knowledge base — cost nothing but a hash lookup instead of a
 * round-trip to Ollama.
 */
export const embeddings = env.CACHE_ENABLED
  ? new CachedEmbeddings(ollamaEmbeddings, env.OLLAMA_EMBEDDING_MODEL, env.EMBEDDING_CACHE_TTL_MS)
  : ollamaEmbeddings;

export const qdrant = new QdrantClient({ url: env.QDRANT_URL });

let vectorStorePromise: Promise<QdrantVectorStore> | undefined;

/**
 * All chunks live in one collection; knowledge bases are separated by a payload
 * field instead of by collection (Qdrant's recommended multi-tenancy shape at
 * this scale). Keeping predicate construction here means a future switch to
 * per-workspace collections only touches this module.
 */
export const WORKSPACE_PAYLOAD_KEY = "metadata.workspaceId";
export const DOCUMENT_PAYLOAD_KEY = "metadata.documentId";

/** Filter shape comes from the client itself so it tracks its version. */
type ScrollFilter = NonNullable<NonNullable<Parameters<QdrantClient["scroll"]>[1]>["filter"]>;

interface PayloadCondition {
  key: string;
  match: { value: string };
}

function payloadMatch(key: string, value: string): PayloadCondition {
  return { key, match: { value } };
}

export function workspaceFilter(workspaceId?: string): Record<string, unknown> {
  return workspaceId ? { must: [payloadMatch(WORKSPACE_PAYLOAD_KEY, workspaceId)] } : {};
}

/** Conditions identifying one document, optionally pinned to a knowledge base. */
export function documentConditions(documentId: string, workspaceId?: string): PayloadCondition[] {
  const conditions = [payloadMatch(DOCUMENT_PAYLOAD_KEY, documentId)];
  if (workspaceId) conditions.push(payloadMatch(WORKSPACE_PAYLOAD_KEY, workspaceId));
  return conditions;
}

async function ensureWorkspaceIndex(): Promise<void> {
  try {
    await qdrant.createPayloadIndex(env.QDRANT_COLLECTION, {
      field_name: WORKSPACE_PAYLOAD_KEY,
      field_schema: "keyword",
      wait: true,
    });
  } catch {
    // Index already exists, or the server is too old to support it: filtering
    // still works, just slower.
  }
}

async function ensureCollection(): Promise<void> {
  const collections = await qdrant.getCollections();
  const exists = collections.collections.some((collection) => collection.name === env.QDRANT_COLLECTION);
  // Discover the model's dimension dynamically. Do not silently reuse a collection
  // created with a different embedding model/dimension.
  const probe = await embeddings.embedQuery("RAG collection dimension probe");

  if (exists) {
    const details = await qdrant.getCollection(env.QDRANT_COLLECTION);
    const vectors = details.config.params.vectors as unknown;
    const size =
      vectors && typeof vectors === "object" && "size" in vectors
        ? Number((vectors as { size: unknown }).size)
        : undefined;
    if (size !== probe.length) {
      throw new Error(
        `Qdrant collection '${env.QDRANT_COLLECTION}' expects ${String(size)} dimensions, ` +
          `but Ollama model '${env.OLLAMA_EMBEDDING_MODEL}' returns ${probe.length}. ` +
          "Use the original embedding model or rebuild the collection and re-index documents.",
      );
    }
    await ensureWorkspaceIndex();
    return;
  }

  try {
    await qdrant.createCollection(env.QDRANT_COLLECTION, {
      vectors: { size: probe.length, distance: "Cosine" },
    });
  } catch (error) {
    // The API and worker may start together; tolerate only the create race if the
    // collection now exists with the expected dimension.
    const refreshed = await qdrant.getCollections();
    const appeared = refreshed.collections.some((collection) => collection.name === env.QDRANT_COLLECTION);
    if (!appeared) throw error;
    const details = await qdrant.getCollection(env.QDRANT_COLLECTION);
    const vectors = details.config.params.vectors as unknown;
    const size =
      vectors && typeof vectors === "object" && "size" in vectors
        ? Number((vectors as { size: unknown }).size)
        : undefined;
    if (size !== probe.length) throw error;
  }

  await ensureWorkspaceIndex();
}

export async function getVectorStore(): Promise<QdrantVectorStore> {
  vectorStorePromise ??= (async () => {
    await ensureCollection();
    return QdrantVectorStore.fromExistingCollection(embeddings, {
      url: env.QDRANT_URL,
      collectionName: env.QDRANT_COLLECTION,
    });
  })();

  try {
    return await vectorStorePromise;
  } catch (error) {
    vectorStorePromise = undefined;
    throw error;
  }
}

export interface StoredChunk {
  chunkIndex: number;
  content: string;
}

/**
 * Candidate chunks for one knowledge base. The filter is applied inside Qdrant so
 * neighbours from another workspace can never leak into an answer.
 */
export async function searchWorkspace(
  workspaceId: string,
  query: string,
  k: number,
): Promise<[import("@langchain/core/documents").DocumentInterface, number][]> {
  const store = await getVectorStore();
  return store.similaritySearchWithScore(query, k, workspaceFilter(workspaceId));
}

/**
 * Read the chunk texts that are actually searchable for a document. Qdrant holds
 * the authoritative copy (Postgres only stores a count), so the viewer shows what
 * retrieval would really match.
 */
export async function fetchDocumentChunks(
  documentId: string,
  workspaceId?: string,
  limit = 500,
): Promise<StoredChunk[]> {
  const collections = await qdrant.getCollections();
  if (!collections.collections.some((collection) => collection.name === env.QDRANT_COLLECTION)) return [];

  const chunks: StoredChunk[] = [];
  let offset: string | undefined;
  const pageSize = Math.min(100, Math.max(10, limit));
  const must = documentConditions(documentId, workspaceId);

  while (chunks.length < limit) {
    const page = await qdrant.scroll(env.QDRANT_COLLECTION, {
      filter: { must } as unknown as ScrollFilter,
      with_payload: true,
      with_vector: false,
      limit: pageSize,
      ...(offset ? { offset } : {}),
    });

    const points = page.points ?? [];
    for (const point of points) {
      const payload = (point.payload ?? {}) as Record<string, unknown>;
      const metadata = (payload.metadata ?? {}) as Record<string, unknown>;
      const content = payload.content;
      if (typeof content !== "string") continue;
      const rawIndex = Number(metadata.chunkIndex ?? 0);
      chunks.push({ chunkIndex: Number.isFinite(rawIndex) ? rawIndex : 0, content });
    }

    const next = page.next_page_offset;
    if (!points.length || next === undefined || next === null) break;
    offset = typeof next === "string" ? next : JSON.stringify(next);
  }

  return chunks.sort((a, b) => a.chunkIndex - b.chunkIndex).slice(0, limit);
}

export async function deleteVectorsForDocument(documentId: string, workspaceId?: string): Promise<void> {
  const collections = await qdrant.getCollections();
  if (!collections.collections.some((collection) => collection.name === env.QDRANT_COLLECTION)) return;
  // Payload metadata is namespaced by the LangChain Qdrant integration.
  await qdrant.delete(env.QDRANT_COLLECTION, {
    filter: { must: documentConditions(documentId, workspaceId) } as unknown as ScrollFilter,
    wait: true,
  });
}
