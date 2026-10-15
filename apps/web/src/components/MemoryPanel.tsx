import type { ChatSession, MemoryFact } from "@rag/contracts";
import { BrainCircuit, ScrollText, Sparkles, X } from "lucide-react";

interface MemoryPanelProps {
  session: ChatSession | null;
  summary: string;
  facts: MemoryFact[];
  onClose: () => void;
}

export function MemoryPanel({ session, summary, facts, onClose }: MemoryPanelProps) {
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="source-drawer" onClick={(event) => event.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <span className="drawer-kicker">LONG-TERM MEMORY</span>
            <h3>会话记忆</h3>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭记忆面板">
            <X size={17} />
          </button>
        </div>

        <div className="memory-explainer">
          <BrainCircuit size={16} />
          <span>
            短期记忆：最近若干轮原文直接进 prompt。长期记忆：更早的对话被压缩成摘要与事实，
            每轮自动回放，所以聊再久也不丢上下文。
          </span>
        </div>

        <div className="memory-section">
          <div className="memory-section-head">
            <ScrollText size={15} /> 滚动摘要
          </div>
          {summary ? (
            <p className="memory-summary">{summary}</p>
          ) : (
            <p className="memory-placeholder">还没生成摘要 —— 对话累计到一定轮数后会自动压缩。</p>
          )}
        </div>

        <div className="memory-section">
          <div className="memory-section-head">
            <Sparkles size={15} /> 长期事实 ({facts.length})
          </div>
          {facts.length === 0 ? (
            <p className="memory-placeholder">暂时没有沉淀出长期事实。</p>
          ) : (
            <ul className="memory-fact-list">
              {facts.map((fact) => (
                <li key={fact.id}>{fact.content}</li>
              ))}
            </ul>
          )}
        </div>

        <div className="source-disclaimer">
          <BrainCircuit size={15} />
          {session ? `当前会话：${session.title}` : "选择一个会话后即可查看它的记忆。"}
        </div>
      </aside>
    </div>
  );
}
