import type {
  ApiError,
  ChatMemory,
  ChatResponse,
  ChatSession,
  DocumentContent,
  DocumentRecord,
  HealthResponse,
  LlmProvider,
  SessionDetail,
  StoredChatMessage,
  UploadResponse,
  Workspace,
} from "@rag/contracts";
import { providerMeta } from "@rag/contracts";

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "/api";

/**
 * Bring-your-own-key "multi-user" mode: the provider keys typed in the setup dialog
 * live in this browser only and travel as request headers, so each visitor is their
 * own tenant without storing credentials on the server.
 */
const KEY_STORAGE = "rag-workbench.provider-keys";
const LEGACY_KEY_STORAGE = "rag-workbench.deepseek-key";
const USER_STORAGE = "rag-workbench.user-name";
const USER_ID_STORAGE = "rag-workbench.user-id";
const PROVIDER_STORAGE = "rag-workbench.llm.provider";
const MODEL_STORAGE = "rag-workbench.llm.model";
const BASE_URL_STORAGE = "rag-workbench.llm.base-url";
const WORKSPACE_STORAGE = "rag-workbench.workspace-id";

function readKeyMap(): Record<string, string> {
  try {
    return JSON.parse(window.localStorage.getItem(KEY_STORAGE) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

let keyMap = readKeyMap();
// Migrate the single-key layout used before multi-provider support.
const legacyKey = window.localStorage.getItem(LEGACY_KEY_STORAGE);
if (legacyKey && !keyMap.deepseek) {
  keyMap = { ...keyMap, deepseek: legacyKey };
  window.localStorage.setItem(KEY_STORAGE, JSON.stringify(keyMap));
}

function persistKeys() {
  window.localStorage.setItem(KEY_STORAGE, JSON.stringify(keyMap));
}

/** Stable per-browser id: scopes conversations and long-term memory server-side. */
let userId = window.localStorage.getItem(USER_ID_STORAGE) ?? "";
if (!userId) {
  userId = crypto.randomUUID();
  window.localStorage.setItem(USER_ID_STORAGE, userId);
}

/**
 * Knowledge base selector. Every request carries it, so documents, uploads, counts
 * and answering all stay inside the same base without passing ids around by hand.
 */
let activeWorkspaceId = window.localStorage.getItem(WORKSPACE_STORAGE) ?? "";

export const workspace = {
  getId: () => activeWorkspaceId,
  setId: (id: string) => {
    activeWorkspaceId = id;
    if (id) window.localStorage.setItem(WORKSPACE_STORAGE, id);
    else window.localStorage.removeItem(WORKSPACE_STORAGE);
  },
};

export type LlmConfig = {
  provider: LlmProvider;
  model: string;
  baseUrl: string;
};

let llm: LlmConfig = {
  provider: (window.localStorage.getItem(PROVIDER_STORAGE) as LlmProvider | null) ?? "deepseek",
  model: window.localStorage.getItem(MODEL_STORAGE) ?? "",
  baseUrl: window.localStorage.getItem(BASE_URL_STORAGE) ?? "",
};

export const identity = {
  getUserId: () => userId,
  getLlm: (): LlmConfig => ({ ...llm, model: llm.model || providerMeta(llm.provider).defaultModel }),
  setLlm: (config: Partial<LlmConfig>) => {
    llm = { ...llm, ...config };
    window.localStorage.setItem(PROVIDER_STORAGE, llm.provider);
    if (llm.model) window.localStorage.setItem(MODEL_STORAGE, llm.model);
    else window.localStorage.removeItem(MODEL_STORAGE);
    if (llm.baseUrl) window.localStorage.setItem(BASE_URL_STORAGE, llm.baseUrl);
    else window.localStorage.removeItem(BASE_URL_STORAGE);
  },
  getKey: (provider: LlmProvider = llm.provider) => keyMap[provider] ?? "",
  hasKey: (provider: LlmProvider = llm.provider) => (keyMap[provider] ?? "").trim().length > 0,
  setKey: (key: string, provider: LlmProvider = llm.provider) => {
    if (key.trim()) keyMap = { ...keyMap, [provider]: key.trim() };
    else delete keyMap[provider];
    persistKeys();
  },
  getUserName: () => window.localStorage.getItem(USER_STORAGE) ?? "",
  setUserName: (name: string) => {
    if (name.trim()) window.localStorage.setItem(USER_STORAGE, name.trim());
    else window.localStorage.removeItem(USER_STORAGE);
  },
};

/** Identity, knowledge base and bring-your-own-key headers every call needs. */
function buildHeaders(init?: RequestInit): Headers {
  const headers = new Headers(init?.headers);
  headers.set("x-user-id", userId);
  if (activeWorkspaceId) headers.set("x-workspace-id", activeWorkspaceId);
  headers.set("x-llm-provider", llm.provider);
  headers.set("x-llm-model", llm.model || providerMeta(llm.provider).defaultModel);
  if (llm.baseUrl) headers.set("x-llm-base-url", llm.baseUrl);
  const key = keyMap[llm.provider];
  if (key) headers.set("x-llm-key", key);
  return headers;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = buildHeaders(init);

  const response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  if (response.status === 204) return undefined as T;

  const payload = (await response.json().catch(() => null)) as T | ApiError | null;
  if (!response.ok) {
    const error =
      payload && typeof payload === "object" && "message" in payload
        ? String(payload.message)
        : `Request failed (${response.status})`;
    throw new Error(error);
  }
  return payload as T;
}

/**
 * Streams one answer over Server-Sent Events, invoking `onToken` as text arrives and
 * resolving with the final envelope (sources, memory, retrieval stats).
 *
 * `EventSource` is deliberately not used: it can only issue GET requests, while this
 * endpoint is a POST that carries the question and the per-user model headers, so the
 * response body is read and framed by hand instead.
 */
async function streamChat(
  question: string,
  sessionId: string | undefined,
  onToken: (text: string) => void,
): Promise<ChatResponse> {
  const response = await fetch(`${API_BASE}/chat`, {
    method: "POST",
    headers: buildHeaders({ headers: { "content-type": "application/json" } }),
    body: JSON.stringify({ question, ...(sessionId ? { sessionId } : {}), stream: true }),
  });

  // Anything that fails before the first token is still a normal JSON error body.
  if (!response.ok || !response.body) {
    const payload = (await response.json().catch(() => null)) as ApiError | null;
    throw new Error(
      payload && typeof payload === "object" && "message" in payload
        ? String(payload.message)
        : `Request failed (${response.status})`,
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let final: ChatResponse | null = null;

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE frames end with a blank line; the trailing piece is an incomplete frame
    // and must stay in the buffer until the rest of it arrives.
    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      const line = frame.split("\n").find((part) => part.startsWith("data:"));
      if (!line) continue;
      let payload: { type?: string } & Record<string, unknown>;
      try {
        payload = JSON.parse(line.slice(5).trim()) as { type?: string } & Record<string, unknown>;
      } catch {
        continue;
      }
      if (payload.type === "token") onToken(typeof payload.text === "string" ? payload.text : "");
      else if (payload.type === "error") throw new Error(String(payload.message ?? "答案生成失败。"));
      else if (payload.type === "done") final = payload as unknown as ChatResponse;
    }
  }

  if (!final) throw new Error("流式响应意外中断，没有收到结果。");
  return final;
}

export const api = {
  health: () => request<HealthResponse>("/health"),
  workspaces: async () => (await request<{ workspaces: Workspace[] }>("/workspaces")).workspaces,
  createWorkspace: (name: string, description = "") =>
    request<{ workspace: Workspace }>("/workspaces", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, description }),
    }),
  renameWorkspace: (id: string, name: string) =>
    request<{ workspace: Workspace }>(`/workspaces/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    }),
  removeWorkspace: (id: string) => request<void>(`/workspaces/${id}`, { method: "DELETE" }),
  documents: async () => (await request<{ documents: DocumentRecord[] }>("/documents")).documents,
  upload: (file: File) => {
    const body = new FormData();
    body.append("file", file);
    return request<UploadResponse>("/documents/upload", { method: "POST", body });
  },
  content: (id: string) => request<DocumentContent>(`/documents/${id}/content`),
  retry: (id: string) =>
    request<{ document: DocumentRecord; message: string }>(`/documents/${id}/retry`, { method: "POST" }),
  remove: (id: string) => request<void>(`/documents/${id}`, { method: "DELETE" }),
  chat: (question: string, sessionId?: string) =>
    request<ChatResponse>("/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question, ...(sessionId ? { sessionId } : {}) }),
    }),
  chatStream: streamChat,
  sessions: async () => (await request<{ sessions: ChatSession[] }>("/sessions")).sessions,
  createSession: (title?: string) =>
    request<{ session: ChatSession }>("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(title ? { title } : {}),
    }),
  session: (id: string) => request<SessionDetail>(`/sessions/${id}`),
  /** Point an existing conversation at another knowledge base, keeping its history. */
  setSessionWorkspace: (id: string, workspaceId: string) =>
    request<{ session: ChatSession }>(`/sessions/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId }),
    }),
  renameSession: (id: string, title: string) =>
    request<{ session: ChatSession }>(`/sessions/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title }),
    }),
  removeSession: (id: string) => request<void>(`/sessions/${id}`, { method: "DELETE" }),
};

export type { ChatMemory, ChatSession, StoredChatMessage };
