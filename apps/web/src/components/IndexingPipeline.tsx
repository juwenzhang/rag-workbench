import type { DocumentRecord } from "@rag/contracts";
import { LoaderCircle, Workflow } from "lucide-react";
import { formatBytes } from "../lib/format";
import { PIPELINE_STEPS, pipelineProgress, stageIndex } from "../lib/pipeline";

/**
 * Live view of the background indexing pipeline: which stage each document is in,
 * and how many chunks have been embedded so far.
 */
export function IndexingPipeline({ documents }: { documents: DocumentRecord[] }) {
  if (documents.length === 0) return null;

  return (
    <section className="pipeline-card" aria-label="索引流水线">
      <div className="pipeline-head">
        <div className="pipeline-title">
          <span className="pipeline-title-icon">
            <Workflow size={17} />
          </span>
          <div>
            <h2>索引流水线</h2>
            <span>{documents.length} 个任务进行中 · 解析 → 切分 → 向量化 → 可检索</span>
          </div>
        </div>
        <span className="pipeline-pulse">
          <LoaderCircle size={15} className="spin" /> 实时
        </span>
      </div>

      <div className="pipeline-list">
        {documents.map((document) => {
          const progress = pipelineProgress(document);
          const current = stageIndex(document.indexStage);
          const total = document.chunkTotal || document.chunkCount;

          return (
            <article className="pipeline-row" key={document.id}>
              <div className="pipeline-row-head">
                <div className="pipeline-file">
                  <strong title={document.filename}>{document.filename}</strong>
                  <span>{formatBytes(document.byteSize)}</span>
                </div>
                <span className="pipeline-percent">{progress}%</span>
              </div>

              <ol className="stepper">
                {PIPELINE_STEPS.map((step, index) => {
                  const state = index < current ? "done" : index === current ? "active" : "todo";
                  return (
                    <li className={`stepper-step step-${state}`} key={step.stage} title={step.hint}>
                      <span className="stepper-dot" />
                      <span className="stepper-label">{step.label}</span>
                    </li>
                  );
                })}
              </ol>

              <div className="pipeline-bar">
                <span style={{ width: `${progress}%` }} />
              </div>
              <div className="pipeline-meta">
                {document.indexStage === "embedding" && total > 0
                  ? `已写入 ${document.chunkDone}/${total} 个片段`
                  : document.indexStage === "chunking"
                    ? "正在切分文本…"
                    : document.status === "queued"
                      ? "等待 worker 领取任务"
                      : "正在收尾"}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
