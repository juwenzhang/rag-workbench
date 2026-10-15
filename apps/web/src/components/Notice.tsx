import { Check, TriangleAlert, X } from "lucide-react";
import type { Notice as NoticeType } from "../types";

export function Notice({ notice, onDismiss }: { notice: NoticeType; onDismiss: () => void }) {
  return (
    <div className={`notice notice-${notice.kind}`} role="status">
      <span>{notice.kind === "success" ? <Check size={16} /> : <TriangleAlert size={16} />}</span>
      <span>{notice.text}</span>
      <button type="button" className="icon-button tiny" onClick={onDismiss} aria-label="关闭提示">
        <X size={14} />
      </button>
    </div>
  );
}
