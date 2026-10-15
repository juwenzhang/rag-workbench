import type { Workspace } from "@rag/contracts";
import { Check, ChevronDown, Database, Layers, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export interface WorkspaceSwitcherProps {
  workspaces: Workspace[];
  activeId: string | null;
  loading: boolean;
  busy: boolean;
  onSwitch: (id: string) => void;
  onCreate: (name: string) => void;
  onDelete: (workspace: Workspace) => void;
}

/** First letters of the name, compact enough for the small avatar square. */
function initials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "WS";
  // CJK names have no word breaks; take up to two leading characters instead.
  if (/^[\u4e00-\u9fa5]/.test(trimmed)) return trimmed.slice(0, 2);
  return (
    trimmed
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "WS"
  );
}

export function WorkspaceSwitcher({
  workspaces,
  activeId,
  loading,
  busy,
  onSwitch,
  onCreate,
  onDelete,
}: WorkspaceSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const active = workspaces.find((workspace) => workspace.id === activeId) ?? null;

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
        setIsCreating(false);
        setDraftName("");
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        setIsCreating(false);
        setDraftName("");
      }
    }
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  function submitCreate() {
    const name = draftName.trim();
    if (!name) return;
    onCreate(name);
    setDraftName("");
    setIsCreating(false);
    setOpen(false);
  }

  return (
    <div className="workspace-switcher" ref={containerRef}>
      <button
        type="button"
        className="workspace-selector"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="menu"
        title="切换知识库"
      >
        <span className="workspace-avatar">{initials(active?.name ?? "")}</span>
        <span className="workspace-copy">
          <strong>{active?.name ?? (loading ? "载入中…" : "选择知识库")}</strong>
          <span>
            {loading ? "正在同步" : `${active?.documentCount ?? 0} 份文档 · ${active?.readyCount ?? 0} 已就绪`}
          </span>
        </span>
        <ChevronDown size={15} className="muted-icon" />
      </button>

      {open && (
        <div className="workspace-menu" role="menu">
          <div className="workspace-menu-head">
            <Layers size={13} />
            <span>回答依据的知识库</span>
          </div>

          <div className="workspace-menu-list">
            {loading && workspaces.length === 0 ? (
              <div className="workspace-menu-empty">正在载入…</div>
            ) : (
              workspaces.map((workspace) => (
                <div
                  key={workspace.id}
                  className={`workspace-option ${workspace.id === activeId ? "workspace-option-active" : ""}`}
                  role="menuitem"
                  tabIndex={0}
                  onClick={() => {
                    if (workspace.id !== activeId) onSwitch(workspace.id);
                    setOpen(false);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      if (workspace.id !== activeId) onSwitch(workspace.id);
                      setOpen(false);
                    }
                  }}
                >
                  <span className="workspace-option-icon">
                    <Database size={14} />
                  </span>
                  <span className="workspace-option-copy">
                    <strong>{workspace.name}</strong>
                    <small>
                      {workspace.documentCount} 份文档 · {workspace.readyCount} 已就绪
                    </small>
                  </span>
                  {workspace.id === activeId ? (
                    <Check size={15} className="workspace-option-check" />
                  ) : (
                    <button
                      type="button"
                      className="icon-button tiny danger-hover"
                      title="删除这个知识库"
                      disabled={busy}
                      onClick={(event) => {
                        event.stopPropagation();
                        onDelete(workspace);
                        setOpen(false);
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          {isCreating ? (
            <div className="workspace-create">
              <input
                autoFocus
                value={draftName}
                maxLength={60}
                placeholder="给新知识库起个名字"
                onChange={(event) => setDraftName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    submitCreate();
                  }
                }}
              />
              <button
                type="button"
                className="workspace-create-save"
                onClick={submitCreate}
                disabled={!draftName.trim()}
              >
                创建
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="new-session-button workspace-create-trigger"
              onClick={() => setIsCreating(true)}
              disabled={busy}
            >
              <span className="new-session-icon">
                <Plus size={16} />
              </span>
              新建知识库
            </button>
          )}
        </div>
      )}
    </div>
  );
}
