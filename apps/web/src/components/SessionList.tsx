import type { ChatSession } from "@rag/contracts";
import { MessageSquareText, Pencil, Plus, Trash2 } from "lucide-react";
import { formatTime } from "../lib/format";

export interface SessionListProps {
  sessions: ChatSession[];
  activeId: string | null;
  loading: boolean;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onRename: (session: ChatSession) => void;
  onDelete: (session: ChatSession) => void;
}

export function SessionList({ sessions, activeId, loading, onSelect, onCreate, onRename, onDelete }: SessionListProps) {
  return (
    <div className="session-block">
      <div className="sidebar-section-head">
        <span>对话会话</span>
        <span className="section-count">{sessions.length}</span>
      </div>

      <button type="button" className="new-session-button" onClick={onCreate}>
        <span className="new-session-icon">
          <Plus size={16} />
        </span>
        新建对话
      </button>

      {loading && sessions.length === 0 ? (
        <div className="session-empty">正在载入会话…</div>
      ) : sessions.length === 0 ? (
        <div className="session-empty">还没有会话，提问即自动创建。</div>
      ) : (
        <div className="session-list">
          {sessions.map((session) => (
            <div
              key={session.id}
              className={`session-row ${session.id === activeId ? "session-row-active" : ""}`}
              onClick={() => onSelect(session.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") onSelect(session.id);
              }}
            >
              <span className="session-row-icon">
                <MessageSquareText size={15} />
              </span>
              <span className="session-row-copy">
                <strong>{session.title}</strong>
                <small>
                  {session.messageCount} 条消息
                  {session.memoryCount > 0 && <> · 记忆 {session.memoryCount}</>}
                  {session.lastMessageAt && <> · {formatTime(session.lastMessageAt)}</>}
                </small>
                {session.workspaceName && <small className="session-row-scope">{session.workspaceName}</small>}
              </span>
              <span className="session-row-actions">
                <button
                  type="button"
                  className="icon-button tiny"
                  title="重命名"
                  onClick={(event) => {
                    event.stopPropagation();
                    onRename(session);
                  }}
                >
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  className="icon-button tiny danger"
                  title="删除会话"
                  onClick={(event) => {
                    event.stopPropagation();
                    onDelete(session);
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
