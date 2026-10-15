import { type LlmProvider, PROVIDERS, providerMeta } from "@rag/contracts";
import { Eye, EyeOff, KeyRound, Sparkles, UserRound } from "lucide-react";
import { useState } from "react";
import type { LlmConfig } from "../lib/api";
import { Modal } from "./Modal";

interface SetupDialogProps {
  initialName: string;
  llm: LlmConfig;
  /** True when the server already has a key for the selected provider. */
  serverKeyReady: boolean;
  /** Reads the key already saved for a provider, so reopening does not wipe it. */
  keyFor: (provider: LlmProvider) => string;
  canSkip: boolean;
  onSave: (input: { name: string; llm: LlmConfig; apiKey: string }) => void;
  onClose: () => void;
}

/**
 * First-run gate and model picker. Name + provider + key is this browser's identity:
 * the key travels as a per-request header (never stored server-side) and the derived
 * user id scopes the conversations, so one deployment can serve several people.
 */
export function SetupDialog({ initialName, llm, serverKeyReady, keyFor, canSkip, onSave, onClose }: SetupDialogProps) {
  const [name, setName] = useState(initialName);
  const [provider, setProvider] = useState<LlmProvider>(llm.provider);
  const [model, setModel] = useState(llm.model || providerMeta(llm.provider).defaultModel);
  const [baseUrl, setBaseUrl] = useState(llm.baseUrl);
  const [apiKey, setApiKey] = useState(() => keyFor(llm.provider));
  const [revealed, setRevealed] = useState(false);

  const meta = providerMeta(provider);
  const needsKey = meta.keyLabel.length > 0;
  const keyReady = !needsKey || apiKey.trim().length > 0 || (provider === "deepseek" && serverKeyReady);
  const canStart = keyReady && model.trim().length > 0;

  function switchProvider(next: LlmProvider) {
    setProvider(next);
    setModel(providerMeta(next).defaultModel);
    setBaseUrl("");
    setApiKey(keyFor(next));
  }

  return (
    <Modal
      kicker="GET STARTED"
      title="选个模型，再开始提问"
      subtitle="填名字 + 挑一个大模型 + 贴上你自己的 Key —— 这就是你的独立身份。"
      icon={<Sparkles size={19} />}
      onClose={canSkip ? onClose : () => undefined}
      locked={!canSkip}
      footer={
        <>
          {canSkip && (
            <button type="button" className="modal-button ghost" onClick={onClose}>
              关闭
            </button>
          )}
          <button
            type="button"
            className="modal-button primary"
            disabled={!canStart}
            onClick={() =>
              onSave({
                name: name.trim(),
                apiKey: apiKey.trim(),
                llm: { provider, model: model.trim(), baseUrl: baseUrl.trim() },
              })
            }
          >
            保存并开始
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">
          <UserRound size={13} /> 你的名字
        </span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="比如：小鹿、Alex、研究搭子"
          maxLength={40}
          autoFocus
        />
        <span className="field-hint">用于标识身份，并隔离你自己的会话与长期记忆。</span>
      </label>

      <div className="field">
        <span className="field-label">模型提供方</span>
        <div className="provider-grid">
          {PROVIDERS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`provider-card ${item.id === provider ? "provider-card-active" : ""}`}
              onClick={() => switchProvider(item.id)}
            >
              <strong>{item.label}</strong>
              <small>{item.caption}</small>
            </button>
          ))}
        </div>
      </div>

      <label className="field">
        <span className="field-label">模型</span>
        <div className="field-with-action">
          <input
            value={model}
            onChange={(event) => setModel(event.target.value)}
            placeholder={meta.defaultModel}
            list="provider-models"
            spellCheck={false}
          />
          <button
            className="icon-button tiny"
            type="button"
            onClick={() => setModel(meta.defaultModel)}
            aria-label="恢复默认模型"
          >
            默认
          </button>
        </div>
        <datalist id="provider-models">
          {meta.models.map((item) => (
            <option key={item} value={item} />
          ))}
        </datalist>
        <span className="field-hint">{meta.models.join(" · ")}（也可以直接手填其它模型名）</span>
      </label>

      {needsKey && (
        <label className="field">
          <span className="field-label">
            <KeyRound size={13} /> {meta.keyLabel}
          </span>
          <div className="field-with-action">
            <input
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              type={revealed ? "text" : "password"}
              placeholder={meta.keyPlaceholder}
              spellCheck={false}
              autoComplete="off"
            />
            <button
              className="icon-button tiny"
              type="button"
              onClick={() => setRevealed((current) => !current)}
              aria-label={revealed ? "隐藏密钥" : "显示密钥"}
            >
              {revealed ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
          <span className="field-hint">
            只存在这个浏览器，随请求头 <code>x-llm-key</code> 发送。 没有 Key？去{" "}
            <a href={meta.docsUrl} target="_blank" rel="noreferrer noopener">
              {meta.docsUrl.replace("https://", "")}
            </a>{" "}
            拿一个。
          </span>
        </label>
      )}

      {meta.allowsBaseUrl && (
        <label className="field">
          <span className="field-label">Base URL（可选）</span>
          <input
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder={provider === "ollama" ? "http://localhost:11434" : "https://api.moonshot.cn/v1"}
            spellCheck={false}
          />
          <span className="field-hint">{meta.keyHint ?? "留空则使用官方地址。"}</span>
        </label>
      )}

      <div className="setup-note">
        <Sparkles size={14} />
        <span>所有提供方都走 LangChain 适配器，切换模型只影响对话生成，检索与向量化仍然是本地 Ollama。</span>
      </div>
    </Modal>
  );
}
