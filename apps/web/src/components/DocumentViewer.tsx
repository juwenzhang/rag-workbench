import type { DocumentRecord } from "@rag/contracts";
import { FileText, Layers, LoaderCircle, ScrollText, Search, TriangleAlert, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { fileKind, formatBytes, formatTime } from "../lib/format";
import { StatusBadge } from "./StatusBadge";

type Tab = "text" | "chunks";
type ViewerState =
  | { kind: "loading" }
  | {
      kind: "ready";
      text: string;
      chunks: { chunkIndex: number; content: string; characters: number }[];
      chunksAvailable: boolean;
    }
  | { kind: "error"; message: string };

/**
 * Read-only document inspector: the parsed text plus the chunk texts that are
 * actually stored in the vector store (i.e. what retrieval can match).
 */
export function DocumentViewer({ document, onClose }: { document: DocumentRecord; onClose: () => void }) {
  const [state, setState] = useState<ViewerState>({ kind: "loading" });
  const [tab, setTab] = useState<Tab>("text");
  const [filter, setFilter] = useState("");

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });

    api
      .content(document.id)
      .then((content) => {
        if (cancelled) return;
        setState({
          kind: "ready",
          text: content.text,
          chunks: content.chunks,
          chunksAvailable: content.chunksAvailable,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({ kind: "error", message: error instanceof Error ? error.message : "无法读取文档内容" });
      });

    return () => {
      cancelled = true;
    };
  }, [document.id]);

  const normalizedFilter = filter.trim().toLowerCase();
  const chunks = state.kind === "ready" ? state.chunks : [];
  const visibleChunks = normalizedFilter
    ? chunks.filter((chunk) => chunk.content.toLowerCase().includes(normalizedFilter))
    : chunks;

  return (
    <div className="viewer-backdrop" onClick={onClose} role="presentation">
      <section className="document-viewer" onClick={(event) => event.stopPropagation()}>
        <header className="viewer-head">
          <div className="viewer-title">
            <span className="viewer-file-icon">
              <FileText size={19} />
            </span>
            <div>
              <h2 title={document.filename}>{document.filename}</h2>
              <span>
                {fileKind(document.filename)} · {formatBytes(document.byteSize)} · {formatTime(document.createdAt)}
                {document.chunkCount > 0 && ` · ${document.chunkCount} chunks`}
              </span>
            </div>
            <StatusBadge status={document.status} />
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭文档查看">
            <X size={17} />
          </button>
        </header>

        <div className="viewer-tabs">
          <button
            type="button"
            className={`viewer-tab ${tab === "text" ? "viewer-tab-active" : ""}`}
            onClick={() => setTab("text")}
          >
            <ScrollText size={14} /> 全文
          </button>
          <button
            type="button"
            className={`viewer-tab ${tab === "chunks" ? "viewer-tab-active" : ""}`}
            onClick={() => setTab("chunks")}
          >
            <Layers size={14} /> 检索分片 {chunks.length > 0 && <b>{chunks.length}</b>}
          </button>
          <div className="viewer-filter">
            <Search size={14} />
            <input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder={tab === "text" ? "（全文暂不支持过滤，切到分片可搜索）" : "在分片中搜索"}
              aria-label="在分片中搜索"
              disabled={tab === "text"}
            />
          </div>
        </div>

        <div className="viewer-body">
          {state.kind === "loading" && (
            <div className="viewer-placeholder">
              <LoaderCircle size={20} className="spin" />
              正在读取文档内容…
            </div>
          )}

          {state.kind === "error" && (
            <div className="viewer-placeholder viewer-error">
              <TriangleAlert size={20} />
              {state.message}
            </div>
          )}

          {state.kind === "ready" && tab === "text" && (
            <article className="viewer-text">{state.text || "（该文档没有提取到文本内容）"}</article>
          )}

          {state.kind === "ready" && tab === "chunks" && (
            <>
              {!state.chunksAvailable && (
                <div className="viewer-note">
                  该文档尚未完成索引，暂无可检索分片。完成后这里会显示每个 chunk 的原文。
                </div>
              )}
              <div className="chunk-list">
                {visibleChunks.map((chunk) => (
                  <article className="chunk-card" key={chunk.chunkIndex}>
                    <header>
                      <span className="chunk-index">#{chunk.chunkIndex}</span>
                      <span className="chunk-meta">{chunk.characters} 字符</span>
                    </header>
                    <p>{chunk.content}</p>
                  </article>
                ))}
                {state.chunksAvailable && visibleChunks.length === 0 && (
                  <div className="viewer-note">没有匹配“{filter}”的分片。</div>
                )}
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
