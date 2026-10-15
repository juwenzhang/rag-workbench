import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { type LlmProvider, providerMeta } from "@rag/contracts";
import { env } from "../config/env.js";

export interface ModelRequest {
  provider: LlmProvider;
  model?: string | undefined;
  /** Bring-your-own key from the browser; falls back to server env for DeepSeek. */
  apiKey?: string | undefined;
  baseUrl?: string | undefined;
  temperature?: number | undefined;
}

export interface HeaderSelection {
  provider: LlmProvider;
  model: string;
  baseUrl?: string | undefined;
  apiKey?: string | undefined;
}

export interface ResolvedModel {
  model: BaseChatModel;
  provider: LlmProvider;
  modelName: string;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

/**
 * Builds the chat model for a request. Adapters are imported lazily so only the
 * provider actually in use is loaded at runtime.
 */
export async function createChatModel(request: ModelRequest): Promise<ResolvedModel> {
  const meta = providerMeta(request.provider);
  const modelName = request.model?.trim() || meta.defaultModel;
  const temperature = request.temperature ?? 0;
  // Callers guarantee a key; Ollama is the only provider that genuinely needs none.
  const apiKey = request.apiKey ?? "";

  switch (request.provider) {
    case "deepseek": {
      const { ChatDeepSeek } = await import("@langchain/deepseek");
      return {
        provider: "deepseek",
        modelName,
        model: new ChatDeepSeek({
          apiKey: apiKey || env.DEEPSEEK_API_KEY || "",
          model: modelName,
          temperature,
          ...(request.baseUrl ? { configuration: { baseURL: request.baseUrl } } : {}),
        }),
      };
    }
    case "openai": {
      const { ChatOpenAI } = await import("@langchain/openai");
      return {
        provider: "openai",
        modelName,
        model: new ChatOpenAI({
          apiKey,
          model: modelName,
          temperature,
          // Enables OpenAI-compatible gateways (Moonshot, Groq, vLLM, Ollama…).
          ...(request.baseUrl ? { configuration: { baseURL: request.baseUrl } } : {}),
        }),
      };
    }
    case "anthropic": {
      const { ChatAnthropic } = await import("@langchain/anthropic");
      return {
        provider: "anthropic",
        modelName,
        model: new ChatAnthropic({
          apiKey,
          model: modelName,
          temperature,
          ...(request.baseUrl ? { anthropicApiUrl: request.baseUrl } : {}),
          // Long system prompts with retrieved excerpts need headroom.
          maxTokens: 4096,
        }),
      };
    }
    case "google": {
      const { ChatGoogleGenerativeAI } = await import("@langchain/google-genai");
      return {
        provider: "google",
        modelName,
        model: new ChatGoogleGenerativeAI({
          apiKey,
          model: modelName,
          temperature,
        }),
      };
    }
    case "ollama": {
      const { ChatOllama } = await import("@langchain/ollama");
      return {
        provider: "ollama",
        modelName,
        model: new ChatOllama({
          model: modelName,
          baseUrl: request.baseUrl || env.OLLAMA_BASE_URL,
          temperature,
        }),
      };
    }
  }
}

/** Reads the per-request model choice from headers and validates it. */
export function modelFromHeaders(headers: Record<string, unknown>): HeaderSelection {
  const providerHeader = firstString(headers["x-llm-provider"]);
  const provider =
    providerHeader &&
    (["deepseek", "openai", "anthropic", "google", "ollama"] as const).includes(providerHeader as LlmProvider)
      ? (providerHeader as LlmProvider)
      : "deepseek";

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
