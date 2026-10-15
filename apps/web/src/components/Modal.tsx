import { X } from "lucide-react";
import { type ReactNode, useEffect } from "react";

interface ModalProps {
  kicker?: string;
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  tone?: "default" | "danger";
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
  /** Blocks backdrop / Esc dismissal while an action is running. */
  locked?: boolean;
}

export function Modal({
  kicker,
  title,
  subtitle,
  icon,
  tone = "default",
  onClose,
  children,
  footer,
  locked = false,
}: ModalProps) {
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !locked) onClose();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [locked, onClose]);

  function dismiss() {
    if (!locked) onClose();
  }

  return (
    <div className="modal-backdrop" onClick={dismiss}>
      <div
        className={`modal-card modal-${tone}`}
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-head">
          {icon && <div className="modal-icon">{icon}</div>}
          <div className="modal-heading">
            {kicker && <span className="modal-kicker">{kicker}</span>}
            <h3>{title}</h3>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button type="button" className="icon-button" onClick={dismiss} aria-label="关闭弹窗">
            <X size={17} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-footer">{footer}</div>
      </div>
    </div>
  );
}
