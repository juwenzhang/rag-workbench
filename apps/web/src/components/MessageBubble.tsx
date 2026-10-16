import type { ChatSource } from "@rag/contracts";
import { ArrowUp, BookOpen, Bot, File, Gauge, Sparkles, TriangleAlert } from "lucide-react";
import type { ChatMessage } from "../types";
import { Markdown } from "./Markdown";

export function MessageBubble({
  message,
  onOpenSource,
}: {
  message: ChatMessage;
  onOpenSource: (source: ChatSource) => void;
}) {
  const isUser = message.role === "user";

  return (
    <div className={`message ${isUser ? "user-message" : "assistant-message"}`}>
      {!isUser && (
        <div className={`assistant-avatar ${message.isError ? "error-avatar" : ""}`}>
          {message.isError ? <TriangleAlert size={16} /> : <Bot size={17} />}
        </div>
      )}
      <div className="message-content">
        <div className="message-author">
          {isUser ? "你" : message.isError ? "请求未完成" : "知识库助手"}
          <span>{isUser ? "YOU" : "AI ASSISTANT"}</span>
        </div>

        <div
          className={`message-bubble ${isUser ? "bubble-user" : "bubble-assistant"} ${message.isError ? "bubble-error" : ""}`}
        >
          {isUser || message.isError ? (
            <span className="plain-text">{message.content}</span>
          ) : (
            <Markdown content={message.content} />
          )}
        </div>

        {!isUser && message.sources && message.sources.length > 0 && (
          <div className="source-citations">
            <div className="source-citations-title">
              <BookOpen size={13} />
              参考来源 <span>{message.sources.length}</span>
              {message.reranked && (
                <em
                  className="rerank-chip"
                  title={`候选 ${message.candidateCount ?? 0} 条 → 重排后 ${message.sources.length} 条`}
                >
                  <Sparkles size={11} /> Rerank {message.rerankMode}
                </em>
              )}
            </div>
            <div className="source-citation-list">
              {message.sources.map((source) =>
                // A source whose document was deleted stays visible for the record,
                // but must not look clickable.
                source.missing ? (
                  <span
                    key={`${source.documentId}-${source.chunkIndex}-${source.label}`}
                    className="source-citation source-citation-missing"
                    title="引用的文档已被删除"
                  >
                    <File size={13} />
                    <span>{source.filename}</span>
                    <b>[{source.label}]</b>
                    <em>已删除</em>
                  </span>
                ) : (
                  <button
                    type="button"
                    key={`${source.documentId}-${source.chunkIndex}-${source.label}`}
                    className="source-citation"
                    onClick={() => onOpenSource(source)}
                  >
                    <File size={13} />
                    <span>{source.filename}</span>
                    <b>[{source.label}]</b>
                    <ArrowUp size={11} className="citation-open" />
                  </button>
                ),
              )}
            </div>
          </div>
        )}

        {!isUser && typeof message.retrievalCount === "number" && (
          <div className="message-footnote">
            <Gauge size={12} />
            {message.candidateCount && message.candidateCount > message.retrievalCount
              ? `候选 ${message.candidateCount} 条，重排后采用 ${message.retrievalCount} 个片段`
              : `本次检索到 ${message.retrievalCount} 个片段`}
            {message.model && (
              <>
                {" "}
                · {message.provider}／{message.model}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
