import { Document } from "@langchain/core/documents";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { env } from "../config/env.js";

export interface ChunkSource {
  documentId: string;
  /** Knowledge base the chunk belongs to; written into the vector payload and used as the retrieval filter. */
  workspaceId: string;
  /**
   * Model that produced this chunk's vector. Also a retrieval filter, because
   * vectors from different models cannot be compared with each other.
   */
  embeddingModel: string;
  filename: string;
  mediaType: string;
  uploadedAt: string;
}

export async function chunkDocument(text: string, source: ChunkSource): Promise<Document[]> {
  if (env.CHUNK_OVERLAP >= env.CHUNK_SIZE) {
    throw new Error("CHUNK_OVERLAP must be smaller than CHUNK_SIZE");
  }

  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: env.CHUNK_SIZE,
    chunkOverlap: env.CHUNK_OVERLAP,
    separators: ["\n\n", "\n", "。", "！", "？", ". ", "! ", "? ", " ", ""],
  });

  const split = await splitter.createDocuments([text], [source]);
  return split
    .map(
      (doc, chunkIndex) =>
        new Document({
          pageContent: doc.pageContent,
          metadata: { ...doc.metadata, chunkIndex },
        }),
    )
    .filter((doc) => doc.pageContent.trim().length > 0);
}

export function formatDocumentsForContext(documents: readonly Document[]): string {
  return documents
    .map((document, index) => {
      const filename = String(document.metadata.filename ?? "unknown document");
      const chunkIndex = Number(document.metadata.chunkIndex ?? index);
      return `[S${index + 1}] source=${filename}, chunk=${chunkIndex}\n${document.pageContent}`;
    })
    .join("\n\n---\n\n");
}
