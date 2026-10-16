import { OllamaEmbeddings } from "@langchain/ollama";
import { QdrantVectorStore } from "@langchain/qdrant";
import { QdrantClient } from "@qdrant/js-client-rest";
import { CachedEmbeddings } from "../cache/embeddings.js";
import { env } from "../config/env.js";
import { labelUnlabeledEmbeddingModel } from "../db/documents.js";

/**
 * Identity of the vector space everything is expected to live in. Stored on each
 * document row, written into each vector's payload, and reused as the Redis
 * namespace — one value answers "which space?" in every layer.
 *
 * Vectors from different models are not comparable: cosine similarity between
 * them is meaningless. So this is an integrity field, not a label.
 * If a second embedding provider is ever added, extend this single expression.
 */
export const EMBEDDING_MODEL_ID = env.OLLAMA_EMBEDDING_MODEL;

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
  ? new CachedEmbeddings(ollamaEmbeddings, EMBEDDING_MODEL_ID, env.EMBEDDING_CACHE_TTL_MS)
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
export const EMBEDDING_MODEL_PAYLOAD_KEY = "metadata.embeddingModel";

/** Filter shape comes from the client itself so it tracks its version. */
type ScrollFilter = NonNullable<NonNullable<Parameters<QdrantClient["scroll"]>[1]>["filter"]>;

interface PayloadCondition {
  key: string;
  match: { value: string };
}

function payloadMatch(key: string, value: string): PayloadCondition {
  return { key, match: { value } };
}

/**
 * Retrieval predicate: one knowledge base *and* one embedding space.
 *
 * The model is part of the filter, not just metadata, so a document indexed by a
 * previous model is excluded from answers rather than quietly diluting them with
 * incomparable vectors.
 *
 * Points written before the model was recorded match the `is_empty` branch and
 * stay searchable: a labelling migration must never make existing data vanish.
 * `labelLegacyVectors` stamps them shortly after startup, after which the model
 * filter applies to them like any other point.
 */
export function retrievalFilter(workspaceId?: string): Record<string, unknown> {
  // `should` is an OR: this model's vectors, or vectors too old to carry a label.
  const modelBranch = [
    payloadMatch(EMBEDDING_MODEL_PAYLOAD_KEY, EMBEDDING_MODEL_ID),
    { is_empty: { key: EMBEDDING_MODEL_PAYLOAD_KEY } },
  ];
  // An empty `must` array is not a meaningful condition, so it is omitted rather
  // than sent as [].
  return workspaceId
    ? { must: [payloadMatch(WORKSPACE_PAYLOAD_KEY, workspaceId)], should: modelBranch }
    : { should: modelBranch };
}

/** Conditions identifying one document, optionally pinned to a knowledge base. */
export function documentConditions(documentId: string, workspaceId?: string): PayloadCondition[] {
  const conditions = [payloadMatch(DOCUMENT_PAYLOAD_KEY, documentId)];
  if (workspaceId) conditions.push(payloadMatch(WORKSPACE_PAYLOAD_KEY, workspaceId));
  return conditions;
}

async function ensurePayloadIndex(fieldName: string): Promise<void> {
  try {
    await qdrant.createPayloadIndex(env.QDRANT_COLLECTION, {
      field_name: fieldName,
      field_schema: "keyword",
      wait: true,
    });
  } catch {
    // Index already exists, or the server is too old to support it: filtering
    // still works, just slower.
  }
}

/** Both fields are filtered on by every retrieval, so both get an index. */
async function ensurePayloadIndexes(): Promise<void> {
  await ensurePayloadIndex(WORKSPACE_PAYLOAD_KEY);
  await ensurePayloadIndex(EMBEDDING_MODEL_PAYLOAD_KEY);
}

/** Vector width, learned from the model itself rather than hard-coded. */
let embeddingDimension: number | undefined;

/** Width of the active vector space; undefined until the collection is probed. */
export function currentEmbeddingDim(): number | undefined {
  return embeddingDimension;
}

/** How many points one process will re-label before leaving the rest to the next. */
const LEGACY_LABEL_LIMIT = 2000;
const LEGACY_LABEL_PAGE = 256;

/**
 * Stamp vectors written before the model was recorded.
 *
 * Retrieval tolerates unlabelled points, but only stamping them makes a later
 * model switch safe — an unlabelled point would be pulled into a search it does
 * not belong to. Filling the field in is truthful rather than a guess: the
 * dimension probe that runs before this proves every stored vector came from a
 * model of the current width, and this deployment has only ever run one model.
 *
 * The payload is rewritten whole, with the existing metadata spread back in,
 * because Qdrant's nested merge semantics vary by version — rebuilding the
 * object keeps `workspaceId` and `documentId` intact under any of them.
 */
async function labelLegacyVectors(): Promise<void> {
  const unstamped = { must: [{ is_empty: { key: EMBEDDING_MODEL_PAYLOAD_KEY } }] };
  let offset: string | undefined;
  let stamped = 0;

  while (stamped < LEGACY_LABEL_LIMIT) {
    const page = await qdrant.scroll(env.QDRANT_COLLECTION, {
      filter: unstamped as unknown as ScrollFilter,
      with_payload: true,
      with_vector: false,
      limit: Math.min(LEGACY_LABEL_PAGE, LEGACY_LABEL_LIMIT - stamped),
      ...(offset ? { offset } : {}),
    });
    const points = page.points ?? [];
    if (points.length === 0) break;

    for (const point of points) {
      const payload = (point.payload ?? {}) as Record<string, unknown>;
      const metadata = (payload.metadata ?? {}) as Record<string, unknown>;
      await qdrant.setPayload(env.QDRANT_COLLECTION, {
        payload: { ...payload, metadata: { ...metadata, embeddingModel: EMBEDDING_MODEL_ID } },
        points: [point.id],
        wait: true,
      });
      stamped += 1;
    }

    // The filter excludes points as soon as they are stamped, so the cursor from
    // this response still points at the first point that has not been seen yet.
    const next = page.next_page_offset;
    if (next === undefined || next === null) break;
    offset = typeof next === "string" ? next : JSON.stringify(next);
  }

  if (stamped === 0) return;

  const rows = await labelUnlabeledEmbeddingModel(EMBEDDING_MODEL_ID, embeddingDimension ?? 0);
  console.warn(
    JSON.stringify({
      event: "embedding.model.backfilled",
      model: EMBEDDING_MODEL_ID,
      vectors: stamped,
      documents: rows,
      complete: stamped < LEGACY_LABEL_LIMIT,
    }),
  );
}

async function ensureCollection(): Promise<void> {
  const collections = await qdrant.getCollections();
  const exists = collections.collections.some((collection) => collection.name === env.QDRANT_COLLECTION);
  // Discover the model's dimension dynamically. Do not silently reuse a collection
  // created with a different embedding model/dimension.
  const probe = await embeddings.embedQuery("RAG collection dimension probe");
  // The dimension check below is what makes labelling old vectors with the
  // current model truthful: same width means the same space as far as this
  // deployment can tell.
  embeddingDimension = probe.length;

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
    await ensurePayloadIndexes();
    await labelLegacyVectors();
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

  // A brand new collection has no legacy points to label.
  await ensurePayloadIndexes();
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
 * neither neighbours from another workspace nor vectors from another embedding
 * model can leak into an answer.
 */
export async function searchWorkspace(
  workspaceId: string,
  query: string,
  k: number,
): Promise<[import("@langchain/core/documents").DocumentInterface, number][]> {
  const store = await getVectorStore();
  return store.similaritySearchWithScore(query, k, retrievalFilter(workspaceId));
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
