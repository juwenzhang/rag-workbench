import type { DocumentStatus } from "@rag/contracts";
import { CheckCircle2, CircleAlert, LoaderCircle, Timer } from "lucide-react";

const statusLabels: Record<DocumentStatus, string> = {
  queued: "等待索引",
  indexing: "索引中",
  ready: "已就绪",
  failed: "失败",
  deleting: "删除中",
  delete_failed: "删除失败",
};

export function StatusBadge({ status }: { status: DocumentStatus }) {
  const Icon =
    status === "ready"
      ? CheckCircle2
      : status === "failed" || status === "delete_failed"
        ? CircleAlert
        : status === "indexing" || status === "deleting"
          ? LoaderCircle
          : Timer;
  return (
    <span className={`status-badge status-${status}`}>
      <Icon size={13} className={status === "indexing" ? "spin" : undefined} />
      {statusLabels[status]}
    </span>
  );
}
