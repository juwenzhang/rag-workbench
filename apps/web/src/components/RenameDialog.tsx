import { Pencil } from "lucide-react";
import { useState } from "react";
import { Modal } from "./Modal";

interface RenameDialogProps {
  title: string;
  initialValue: string;
  placeholder?: string;
  onSave: (value: string) => void;
  onClose: () => void;
}

export function RenameDialog({ title, initialValue, placeholder, onSave, onClose }: RenameDialogProps) {
  const [value, setValue] = useState(initialValue);

  return (
    <Modal
      kicker="RENAME"
      title={title}
      icon={<Pencil size={18} />}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="modal-button ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="modal-button primary"
            disabled={value.trim().length === 0}
            onClick={() => onSave(value.trim())}
          >
            保存
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">名称</span>
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={placeholder}
          maxLength={120}
          autoFocus
          onKeyDown={(event) => {
            if (event.key === "Enter" && value.trim()) onSave(value.trim());
          }}
        />
      </label>
    </Modal>
  );
}
