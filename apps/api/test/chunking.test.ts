import { describe, expect, it } from "vitest";
import { chunkDocument } from "../src/rag/chunking.js";

describe("chunkDocument", () => {
  it("preserves source metadata and adds stable chunk indexes", async () => {
    const text = Array.from(
      { length: 45 },
      (_, index) => `第 ${index + 1} 条规则：系统处理业务数据并保留审计信息。`,
    ).join("\n\n");
    const workspaceId = "7c1e6de3-2c6a-4f36-9c0f-5b0d3f2b8a11";
    const chunks = await chunkDocument(text, {
      documentId: "22f1f6ab-91c8-4a93-89b9-6a6d0049f106",
      workspaceId,
      embeddingModel: "test-embedding-model",
      filename: "rules.md",
      mediaType: "text/plain",
      uploadedAt: "2026-01-01T00:00:00.000Z",
    });

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]?.metadata.filename).toBe("rules.md");
    expect(chunks[0]?.metadata.documentId).toBe("22f1f6ab-91c8-4a93-89b9-6a6d0049f106");
    // Every chunk carries its knowledge base so retrieval can filter inside Qdrant.
    expect(chunks.every((chunk) => chunk.metadata.workspaceId === workspaceId)).toBe(true);
    // And the model, so an answer can never mix incomparable vector spaces.
    expect(chunks.every((chunk) => chunk.metadata.embeddingModel === "test-embedding-model")).toBe(true);
    expect(chunks.map((chunk) => chunk.metadata.chunkIndex)).toEqual(chunks.map((_, index) => index));
    expect(chunks.every((chunk) => chunk.pageContent.trim().length > 0)).toBe(true);
  });
});
