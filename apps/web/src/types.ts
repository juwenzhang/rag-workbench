import type { ChatSource } from "@rag/contracts";

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: ChatSource[];
  retrievalCount?: number;
  /** Present on assistant messages: two-stage retrieval outcome. */
  reranked?: boolean;
  rerankMode?: string;
  candidateCount?: number;
  /** Provider / model that produced an assistant answer. */
  provider?: string;
  model?: string;
  createdAt?: string;
  isError?: boolean;
};

export type Notice = {
  kind: "error" | "success";
  text: string;
};
