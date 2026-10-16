import type { DocumentRecord, HealthResponse } from "@rag/contracts";
import { FileUp, FolderOpen, LoaderCircle, Plus, RefreshCw, Search, ShieldCheck, Sparkles, X } from "lucide-react";
import { type DragEvent, useRef, useState } from "react";
import type { DocumentListProps } from "./DocumentList";
import { DocumentList } from "./DocumentList";
import type { SessionListProps } from "./SessionList";
import { SessionList } from "./SessionList";
import { StatsGrid } from "./StatsGrid";
import type { WorkspaceSwitcherProps } from "./WorkspaceSwitcher";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

/** Knowledge-base counters, surfaced in the sidebar so the chat keeps the width. */
export interface SidebarStats {
  readyCount: number;
  chunkCount: number;
  indexingCount: number;
}

interface SidebarProps {
  documents: DocumentRecord[];
  health: HealthResponse | null;
  query: string;
  onQueryChange: (value: string) => void;
  onFiles: (files: FileList | File[]) => void;
  isUploading: boolean;
  onRefreshHealth: () => void;
  statsProps: SidebarStats;
  sessionProps: SessionListProps;
  listProps: Omit<DocumentListProps, "documents">;
  workspaceProps: WorkspaceSwitcherProps;
}

export function Sidebar({
  documents,
  health,
  query,
  onQueryChange,
  onFiles,
  isUploading,
  onRefreshHealth,
  statsProps,
  sessionProps,
  listProps,
  workspaceProps,
}: SidebarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    void onFiles(event.dataTransfer.files);
  }

  return (
    <aside className="sidebar">
      <div className="brand-lockup">
        <div className="brand-mark">
          <Sparkles size={19} strokeWidth={2.2} />
        </div>
        <div>
          <div className="brand-name">Knowledge Studio</div>
          <div className="brand-subtitle">LOCAL RAG WORKSPACE</div>
        </div>
      </div>

      <WorkspaceSwitcher {...workspaceProps} />

      <StatsGrid {...statsProps} />

      <SessionList {...sessionProps} />

      <div className="sidebar-section-head">
        <span>知识库</span>
        <span className="section-count">{documents.length}</span>
      </div>

      <button
        type="button"
        className="upload-tile"
        onClick={() => fileInputRef.current?.click()}
        disabled={isUploading}
      >
        <span className="upload-tile-icon">
          <FileUp size={18} />
        </span>
        <span className="upload-tile-copy">
          <strong>添加文档</strong>
          <small>PDF、DOCX、MD、TXT</small>
        </span>
        {isUploading ? <LoaderCircle size={16} className="spin" /> : <Plus size={17} />}
      </button>
      <input
        ref={fileInputRef}
        type="file"
        hidden
        accept=".pdf,.docx,.md,.markdown,.txt"
        onChange={(event) => event.target.files && void onFiles(event.target.files)}
      />

      <div className="doc-search">
        <Search size={14} />
        <input
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="搜索已上传文档"
          aria-label="搜索文档"
        />
        {query && (
          <button type="button" className="icon-button tiny" onClick={() => onQueryChange("")} aria-label="清除搜索">
            <X size={13} />
          </button>
        )}
      </div>

      <div
        className={`drop-area ${isDragging ? "drop-area-active" : ""}`}
        onDragOver={(event) => {
          event.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
      >
        <FolderOpen size={16} />
        <span>拖放文件到这里上传</span>
      </div>

      <DocumentList documents={documents} {...listProps} />

      <div className="sidebar-bottom">
        <div className="service-health-row">
          <span className={`health-dot ${health?.status === "ok" ? "online" : "offline"}`} />
          <span>{health?.status === "ok" ? "所有服务运行正常" : "服务状态待检查"}</span>
          <button type="button" className="icon-button tiny" title="刷新健康状态" onClick={onRefreshHealth}>
            <RefreshCw size={13} />
          </button>
        </div>
        <div className="infra-caption">
          <ShieldCheck size={13} /> Ollama 本地向量化 · Qdrant 检索
        </div>
      </div>
    </aside>
  );
}
