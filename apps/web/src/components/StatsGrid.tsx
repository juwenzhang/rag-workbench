import { Activity, BookOpen, FileText } from "lucide-react";

export function StatsGrid({
  readyCount,
  chunkCount,
  indexingCount,
}: {
  readyCount: number;
  chunkCount: number;
  indexingCount: number;
}) {
  return (
    <section className="stats-grid" aria-label="知识库统计">
      <div className="stat-card">
        <div className="stat-icon purple">
          <BookOpen size={18} />
        </div>
        <div className="stat-copy">
          <span>已索引文档</span>
          <strong>
            {readyCount}
            <small> 份</small>
          </strong>
        </div>
        <span className="stat-foot">Ready</span>
      </div>
      <div className="stat-card">
        <div className="stat-icon blue">
          <FileText size={18} />
        </div>
        <div className="stat-copy">
          <span>知识片段</span>
          <strong>
            {chunkCount.toLocaleString()}
            <small> chunks</small>
          </strong>
        </div>
        <span className="stat-foot">Indexed</span>
      </div>
      <div className="stat-card">
        <div className="stat-icon amber">
          <Activity size={18} />
        </div>
        <div className="stat-copy">
          <span>索引任务</span>
          <strong>
            {indexingCount}
            <small> 个进行中</small>
          </strong>
        </div>
        <span className="stat-foot">Live</span>
      </div>
    </section>
  );
}
