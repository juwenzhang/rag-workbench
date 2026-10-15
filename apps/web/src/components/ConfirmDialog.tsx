import { TriangleAlert } from "lucide-react";
import { Modal } from "./Modal";

interface ConfirmDialogProps {
  title: string;
  subtitle?: string;
  /** The thing being removed, rendered in a highlighted card. */
  target: { primary: string; secondary?: string };
  consequences: string[];
  confirmLabel?: string;
  cancelLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({
  title,
  subtitle,
  target,
  consequences,
  confirmLabel = "确认删除",
  cancelLabel = "再想想",
  busy = false,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  return (
    <Modal
      kicker="CONFIRM"
      title={title}
      tone="danger"
      icon={<TriangleAlert size={19} />}
      {...(subtitle ? { subtitle } : {})}
      onClose={onClose}
      locked={busy}
      footer={
        <>
          <button type="button" className="modal-button ghost" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </button>
          <button type="button" className="modal-button danger" onClick={onConfirm} disabled={busy}>
            {busy ? "处理中…" : confirmLabel}
          </button>
        </>
      }
    >
      <div className="confirm-target">
        <div className="confirm-target-copy">
          <strong>{target.primary}</strong>
          {target.secondary && <span>{target.secondary}</span>}
        </div>
      </div>
      {consequences.length > 0 && (
        <ul className="confirm-consequences">
          {consequences.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
