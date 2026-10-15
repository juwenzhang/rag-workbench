import { z } from "zod";

/**
 * Provider catalogue shared by the API and the web app. Every entry is backed by a
 * LangChain chat adapter, so switching provider is a server-side one-liner.
 */
export const llmProviderSchema = z.enum(["deepseek", "openai", "anthropic", "google", "ollama"]);

export interface ProviderMeta {
  id: LlmProvider;
  label: string;
  /** Shown under the provider name in the picker. */
  caption: string;
  defaultModel: string;
  models: string[];
  /** Empty means no credential is needed (local Ollama). */
  keyLabel: string;
  keyPlaceholder: string;
  /** OpenAI-compatible gateways (Moonshot, Groq, vLLM…) let you override the endpoint. */
  allowsBaseUrl: boolean;
  keyHint?: string;
  docsUrl: string;
}

export const PROVIDERS: ProviderMeta[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    caption: "性价比高，中文强",
    defaultModel: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner"],
    keyLabel: "DeepSeek API Key",
    keyPlaceholder: "sk-...",
    allowsBaseUrl: true,
    docsUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "openai",
    label: "OpenAI",
    caption: "也兼容 Moonshot / Groq / vLLM",
    defaultModel: "gpt-4o-mini",
    models: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1"],
    keyLabel: "OpenAI API Key",
    keyPlaceholder: "sk-proj-...",
    allowsBaseUrl: true,
    keyHint: "填了自定义 Base URL 就能接 MoonShot、Groq、vLLM 等 OpenAI 兼容网关。",
    docsUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    caption: "Claude 系列",
    defaultModel: "claude-sonnet-4-5",
    models: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-3-5-haiku-latest"],
    keyLabel: "Anthropic API Key",
    keyPlaceholder: "sk-ant-...",
    allowsBaseUrl: false,
    docsUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "google",
    label: "Google Gemini",
    caption: "Gemini 系列",
    defaultModel: "gemini-2.5-flash",
    models: ["gemini-2.5-flash", "gemini-2.5-pro"],
    keyLabel: "Google AI API Key",
    keyPlaceholder: "AIza...",
    allowsBaseUrl: false,
    docsUrl: "https://aistudio.google.com/apikey",
  },
  {
    id: "ollama",
    label: "Ollama 本地",
    caption: "完全离线，无需 Key",
    defaultModel: "qwen2.5:7b",
    models: ["qwen2.5:7b", "llama3.2", "qwen3:8b"],
    keyLabel: "",
    keyPlaceholder: "",
    allowsBaseUrl: true,
    keyHint: "需要先在 Ollama 里 pull 好模型；留空 Base URL 则使用容器内地址。",
    docsUrl: "https://ollama.com/search",
  },
];

/** What the browser asks the API to use for this request. */
export const llmSelectionSchema = z.object({
  provider: llmProviderSchema.default("deepseek"),
  model: z.string().trim().min(1).max(120).optional(),
  baseUrl: z.string().trim().url().max(300).optional(),
});

export type LlmProvider = z.infer<typeof llmProviderSchema>;
export type LlmSelection = z.infer<typeof llmSelectionSchema>;

const FALLBACK_PROVIDER: ProviderMeta = {
  id: "deepseek",
  label: "DeepSeek",
  caption: "默认",
  defaultModel: "deepseek-chat",
  models: ["deepseek-chat"],
  keyLabel: "DeepSeek API Key",
  keyPlaceholder: "sk-...",
  allowsBaseUrl: true,
  docsUrl: "https://platform.deepseek.com/api_keys",
};

export function providerMeta(id: LlmProvider): ProviderMeta {
  return PROVIDERS.find((provider) => provider.id === id) ?? FALLBACK_PROVIDER;
}
