import { type LlmProvider, providerMeta } from "@rag/contracts";
import type { HeaderSelection } from "../rag/models";

/**
 * Transport-side model selection.
 *
 * Reading headers is the adapter's job; `rag/models` only knows how to build a
 * model once told which one. Keeping the parsing here means the engine module has
 * no opinion about `x-llm-*` headers at all.
 */

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

const PROVIDERS: readonly LlmProvider[] = ["deepseek", "openai", "anthropic", "google", "ollama"];

export function modelFromHeaders(headers: Record<string, unknown>): HeaderSelection {
  const providerHeader = firstString(headers["x-llm-provider"]);
  const provider =
    providerHeader && PROVIDERS.includes(providerHeader as LlmProvider) ? (providerHeader as LlmProvider) : "deepseek";

  const baseUrl = firstString(headers["x-llm-base-url"]);
  const meta = providerMeta(provider);
  // Only providers that advertise a gateway field may override the endpoint.
  const gateway = meta.allowsBaseUrl && baseUrl && /^https?:\/\//.test(baseUrl) ? baseUrl : undefined;
  const apiKey = firstString(headers["x-llm-key"], headers["x-deepseek-api-key"]);
  return {
    provider,
    model: firstString(headers["x-llm-model"]) ?? meta.defaultModel,
    ...(gateway ? { baseUrl: gateway } : {}),
    ...(apiKey ? { apiKey } : {}),
  };
}
