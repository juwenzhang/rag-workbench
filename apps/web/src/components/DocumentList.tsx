import type { DocumentRecord } from "@rag/contracts";
import { CircleAlert, Eye, FileText, LoaderCircle, RefreshCw, Trash2 } from "lucide-react";
import { fileKind, formatBytes, formatTime } from "../lib/format";
import { isActive, pipelineProgress, stageLabel } from "../lib/pipeline";
import { StatusBadge } from "./StatusBadge";

export interface DocumentListProps {
  documents: DocumentRecord[];
  loading: boolean;
  query: string;
  onView: (document: DocumentRecord) => void;
  onRetry: (id: string) => void;
  onRemove: (document: DocumentRecord) => void;
}

export function DocumentList({ documents, loading, query, onView, onRetry, onRemove }: DocumentListProps) {
  if (loading) {
    return (
      <div className="empty-docs">
        <LoaderCircle size={17} className="spin" />
        正在读取文档…
      </div>
    );
  }

  if (documents.length === 0) {
    return (
      <div className="empty-docs">
        <FileText size={19} />
        <span>{query ? "没有匹配文档" : "尚未添加文档"}</span>
        <small>{query ? "试试其他关键词" : "上传资料后即可开始检索"}</small>
      </div>
    );
  }

  return (
    <div className="document-list">
      {documents.map((document) => {
        const progress = pipelineProgress(document);
        return (
          <div className="document-row" key={document.id}>
            <div className={`file-type type-${fileKind(document.filename).toLowerCase()}`}>
              {fileKind(document.filename)}
            </div>

            <div className="document-copy">
              <button
                type="button"
                className="document-name"
                title={`查看 ${document.filename}`}
                onClick={() => onView(document)}
              >
                {document.filename}
              </button>
              <div className="document-meta">
                {formatBytes(document.byteSize)} ·{" "}
                {document.chunkCount ? `${document.chunkCount} chunks` : formatTime(document.createdAt)}
              </div>
              <StatusBadge status={document.status} />
              {document.embeddingStale && (
                <span
                  className="document-stale"
                  title={`向量由「${document.embeddingModel}」生成，与当前 embedding 模型不是同一个向量空间，检索时会跳过它。点右侧刷新按钮可按当前模型重建。`}
                >
                  <CircleAlert size={11} />
                  其它模型索引
                </span>
              )}
              {isActive(document) && (
                <div className="document-progress" title={`当前阶段：${stageLabel(document.indexStage)}`}>
                  <span style={{ width: `${progress}%` }} />
                </div>
              )}
              {document.status === "failed" && document.errorMessage && (
                <div className="document-error" title={document.errorMessage}>
                  {document.errorMessage}
                </div>
              )}
            </div>

            <div className="document-actions">
              <button type="button" className="icon-button tiny" title="查看文档内容" onClick={() => onView(document)}>
                <Eye size={13} />
              </button>
              {(document.status === "failed" || document.embeddingStale) && (
                <button
                  type="button"
                  className="icon-button tiny"
                  title={document.status === "failed" ? "重新索引" : "按当前模型重建向量"}
                  onClick={() => onRetry(document.id)}
                >
                  <RefreshCw size={13} />
                </button>
              )}
              <button
                type="button"
                className="icon-button tiny danger-hover"
                title="删除文档"
                onClick={() => onRemove(document)}
                disabled={document.status === "indexing" || document.status === "deleting"}
              >
                <Trash2 size={13} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
