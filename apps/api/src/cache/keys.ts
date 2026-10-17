/**
 * The complete key space of the cache.
 *
 * Internal to `cache/`: nothing outside this folder should know that a key is a
 * string, let alone how one is spelled. Callers ask the repositories for a
 * *thing* ("the workspace list for this owner"), and the layout stays here so it
 * can change without touching a single call site.
 *
 * Every key is namespaced `rag:` so one Redis instance can host other tenants
 * (the queue uses `bull:`), and so ops can target cache data with `SCAN rag:*`.
 */
export const cacheKeys = {
  workspaceList: (owner: string) => `rag:cache:list:workspaces:${owner}`,

  /**
   * Session lists are per knowledge base, so the key carries one dimension more
   * than the workspace list — plus a generation number that retires every
   * variant at once (see `invalidateSessionList`).
   */
  sessionList: (owner: string, workspaceId: string | null, generation: string) =>
    `rag:cache:list:sessions:${owner}:${workspaceId ?? "all"}:${generation}`,
  sessionListGeneration: (owner: string) => `rag:cache:sessrev:${owner}`,

  /**
   * Answers are keyed by a digest of everything that can change them; the digest
   * is computed by `answer-cache.ts`, because what makes two questions the same
   * is a caching decision, not a layout one.
   */
  answer: (digest: string) => `rag:cache:answer:${digest}`,
  answerLock: (digest: string) => `rag:cache:lock:${digest}`,

  /**
   * Generation of a knowledge base's searchable document set. Part of the answer
   * digest, so indexing or deleting one document retires every cached answer for
   * that base without scanning for keys.
   */
  workspaceGeneration: (workspaceId: string) => `rag:cache:wsrev:${workspaceId}`,

  /** Embedding vectors, namespaced by model so two spaces never share an entry. */
  embedding: (model: string, digest: string) => `rag:emb:${model}:${digest}`,
};
