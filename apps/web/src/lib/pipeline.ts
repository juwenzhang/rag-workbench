import type { DocumentRecord, IndexStage } from "@rag/contracts";

export interface PipelineStep {
  stage: IndexStage;
  label: string;
  hint: string;
}

/** Order matters: the UI renders these left to right as the indexing pipeline. */
export const PIPELINE_STEPS: readonly PipelineStep[] = [
  { stage: "queued", label: "排队", hint: "已写入数据库，等待 worker 领取" },
  { stage: "chunking", label: "切分", hint: "按 CHUNK_SIZE 切分为可检索片段" },
  { stage: "embedding", label: "向量化", hint: "Ollama 生成向量并写入 Qdrant" },
  { stage: "ready", label: "就绪", hint: "已进入检索范围，可被引用" },
];

export function stageIndex(stage: IndexStage): number {
  const index = PIPELINE_STEPS.findIndex((step) => step.stage === stage);
  return index === -1 ? 0 : index;
}

export function stageLabel(stage: IndexStage): string {
  return PIPELINE_STEPS[stageIndex(stage)]?.label ?? stage;
}

/** Best-effort 0..100 progress derived from the reported stage and chunk counters. */
export function pipelineProgress(document: DocumentRecord): number {
  if (document.status === "failed" || document.indexStage === "failed") return 100;
  const step = stageIndex(document.indexStage);
  const total = document.chunkTotal > 0 ? document.chunkTotal : document.chunkCount;

  if (document.indexStage === "embedding" && total > 0) {
    const ratio = Math.min(1, document.chunkDone / total);
    return Math.round(35 + ratio * 60);
  }
  return [8, 25, 35, 100][step] ?? 8;
}

export function isActive(document: DocumentRecord): boolean {
  return document.status === "queued" || document.status === "indexing";
}
