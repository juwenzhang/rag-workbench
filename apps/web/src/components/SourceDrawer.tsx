import type { ChatSource } from "@rag/contracts";
import { FileText, ShieldCheck, X } from "lucide-react";

export function SourceDrawer({ source, onClose }: { source: ChatSource; onClose: () => void }) {
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="source-drawer" onClick={(event) => event.stopPropagation()}>
        <div className="drawer-head">
          <div>
            <span className="drawer-kicker">RETRIEVED SOURCE</span>
            <h3>引用详情</h3>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭引用详情">
            <X size={17} />
          </button>
        </div>

        <div className="source-file-card">
          <div className="source-doc-icon">
            <FileText size={19} />
          </div>
          <div>
            <strong>{source.filename}</strong>
            <span>Chunk #{source.chunkIndex}</span>
          </div>
          <div className="source-label">[{source.label}]</div>
        </div>

        <div className="source-content-label">原文片段</div>
        <blockquote className="source-excerpt">{source.excerpt}</blockquote>

        <div className="source-disclaimer">
          <ShieldCheck size={15} />
          引用来源来自本次检索结果。引用本身不代表答案的每项声明都已自动完成事实核验。
        </div>
      </aside>
    </div>
  );
}
