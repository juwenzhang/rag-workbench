import { providerMeta } from "@rag/contracts";
import { KeyRound, RefreshCw, Sparkles } from "lucide-react";
import type { LlmConfig } from "../lib/api";
import type { ThemeMode } from "../lib/theme";
import { ThemeSwitcher } from "./ThemeSwitcher";

interface TopbarProps {
  onRefresh: () => void;
  userName: string;
  hasKey: boolean;
  llm: LlmConfig;
  onOpenSetup: () => void;
  themeMode: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
}

export function Topbar({ onRefresh, userName, hasKey, llm, onOpenSetup, themeMode, onThemeChange }: TopbarProps) {
  const initial = userName.trim().slice(0, 1).toUpperCase() || "?";
  const meta = providerMeta(llm.provider);

  return (
    <header className="topbar">
      <div className="breadcrumb">
        <span>Workspace</span>
        <span className="crumb-divider">/</span>
        <strong>知识问答</strong>
      </div>
      <div className="topbar-actions">
        <button type="button" className="model-chip" onClick={onOpenSetup} title="切换模型 / 配置 Key">
          <span className={`model-chip-dot provider-${llm.provider}`} />
          <span className="model-chip-copy">
            <strong>{meta.label}</strong>
            <small>{llm.model || meta.defaultModel}</small>
          </span>
          <Sparkles size={12} className="muted-icon" />
        </button>
        <div className="model-pill">
          <span className="model-dot ollama-dot" /> Ollama Embeddings
        </div>
        <button
          type="button"
          className="identity-chip"
          onClick={onOpenSetup}
          title={hasKey ? "已使用本地 API Key，点击修改" : "配置你的名字与模型 Key"}
        >
          <span className="identity-avatar">{initial}</span>
          <span className="identity-copy">
            <strong>{userName.trim() || "未命名用户"}</strong>
            <small>{hasKey ? "自带 Key" : "服务端 Key"}</small>
          </span>
          <KeyRound size={13} className="muted-icon" />
        </button>
        <ThemeSwitcher mode={themeMode} onChange={onThemeChange} />
        <button type="button" className="icon-button" title="刷新文档" onClick={onRefresh}>
          <RefreshCw size={16} />
        </button>
      </div>
    </header>
  );
}
