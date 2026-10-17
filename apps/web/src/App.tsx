import type {
  ChatSession,
  ChatSource,
  DocumentRecord,
  HealthResponse,
  MemoryFact,
  SessionDetail,
  Workspace,
} from "@rag/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatPanel } from "./components/ChatPanel";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { DocumentViewer } from "./components/DocumentViewer";
import { IndexingPipeline } from "./components/IndexingPipeline";
import { MemoryPanel } from "./components/MemoryPanel";
import { Notice } from "./components/Notice";
import { RenameDialog } from "./components/RenameDialog";
import { SetupDialog } from "./components/SetupDialog";
import { Sidebar } from "./components/Sidebar";
import { SourceDrawer } from "./components/SourceDrawer";
import { Topbar } from "./components/Topbar";
import { api, identity, type LlmConfig, workspace } from "./lib/api";
import { formatBytes } from "./lib/format";
import { isActive } from "./lib/pipeline";
import { applyTheme, readThemeMode, resolveTheme, storeThemeMode, type ThemeMode, watchSystemTheme } from "./lib/theme";
import type { ChatMessage, Notice as NoticeState } from "./types";

/** What the delete confirmation is currently asking about. */
type PendingRemoval =
  | { kind: "document"; document: DocumentRecord }
  | { kind: "session"; session: ChatSession }
  | { kind: "workspace"; workspace: Workspace };

const SESSION_STORAGE_KEY = "rag-workbench.session-id";

function toChatMessages(detail: SessionDetail): ChatMessage[] {
  return detail.messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    sources: message.sources,
    // exactOptionalPropertyTypes: only set the optional fields when present.
    ...(message.retrievalCount !== null ? { retrievalCount: message.retrievalCount } : {}),
    ...(message.reranked !== null ? { reranked: message.reranked } : {}),
    ...(message.rerankMode !== null ? { rerankMode: message.rerankMode } : {}),
    ...(message.candidateCount !== null ? { candidateCount: message.candidateCount } : {}),
    ...(message.provider !== null ? { provider: message.provider } : {}),
    ...(message.model !== null ? { model: message.model } : {}),
    createdAt: message.createdAt,
  }));
}

export default function App() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(() => workspace.getId() || null);
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(true);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [loadingDocuments, setLoadingDocuments] = useState(true);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  /**
   * A viewer preference, not server state: stored locally and applied directly
   * to <html data-theme>. `system` is resolved before it reaches the DOM, so
   * the CSS layer only ever sees a concrete light/dark value.
   */
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => readThemeMode());
  const [activeSource, setActiveSource] = useState<ChatSource | null>(null);
  const [viewing, setViewing] = useState<DocumentRecord | null>(null);
  const [query, setQuery] = useState("");
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(() => window.localStorage.getItem(SESSION_STORAGE_KEY));
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [memory, setMemory] = useState<{ summary: string; facts: MemoryFact[] }>({ summary: "", facts: [] });
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [userName, setUserName] = useState(() => identity.getUserName());
  const [llmConfig, setLlmConfig] = useState<LlmConfig>(() => identity.getLlm());
  const [setupOpen, setSetupOpen] = useState(() => identity.getUserName().length === 0);
  const [pendingRemoval, setPendingRemoval] = useState<PendingRemoval | null>(null);
  const [removing, setRemoving] = useState(false);
  const [renaming, setRenaming] = useState<ChatSession | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const refreshDocuments = useCallback(async () => {
    try {
      const result = await api.documents();
      setDocuments(result);
      // Keep the viewer in sync while a document finishes indexing in the background.
      setViewing((current) => (current ? (result.find((doc) => doc.id === current.id) ?? current) : current));
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "无法加载文档列表" });
    } finally {
      setLoadingDocuments(false);
    }
  }, []);

  const refreshHealth = useCallback(async () => {
    try {
      setHealth(await api.health());
    } catch {
      setHealth({ status: "degraded", services: { api: "error" } });
    }
  }, []);

  const refreshWorkspaces = useCallback(async (): Promise<Workspace[]> => {
    try {
      const list = await api.workspaces();
      setWorkspaces(list);
      return list;
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "无法加载知识库列表" });
      return [];
    }
  }, []);

  const refreshSessions = useCallback(async () => {
    try {
      setSessions(await api.sessions());
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "无法加载会话列表" });
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  // Knowledge bases resolve first: every other read is scoped to one of them.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const list = await refreshWorkspaces();
      if (cancelled) return;
      const stored = workspace.getId();
      const current = list.find((item) => item.id === stored) ?? list[0] ?? null;
      if (current) {
        workspace.setId(current.id);
        setActiveWorkspaceId(current.id);
      }
      setLoadingWorkspaces(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshWorkspaces]);

  /**
   * Load the list once a knowledge base is known: it is scoped to one, and asking
   * before that would pull in every base's conversations. Later switches refresh
   * from their own handlers, *after* re-pointing the open conversation — doing it
   * here on every change would race that PATCH and show the old scope.
   */
  const sessionsLoadedRef = useRef(false);
  const restoredRef = useRef(false);
  useEffect(() => {
    if (sessionsLoadedRef.current || !activeWorkspaceId) return;
    sessionsLoadedRef.current = true;
    void refreshSessions();
  }, [activeWorkspaceId, refreshSessions]);

  // Stable identity so the restore effect below can depend on it safely.
  const openSession = useCallback(async (id: string) => {
    setLoadingHistory(true);
    setNotice(null);
    try {
      const detail = await api.session(id);
      setSessionId(id);
      window.localStorage.setItem(SESSION_STORAGE_KEY, id);
      setChatMessages(toChatMessages(detail));
      setMemory({ summary: detail.memory.summary, facts: detail.memory.facts });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "无法载入会话历史" });
    } finally {
      setLoadingHistory(false);
      composerRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    if (restoredRef.current || loadingSessions) return;
    restoredRef.current = true;

    const stored = sessionId;
    const exists = stored ? sessions.some((session) => session.id === stored) : false;
    if (exists && stored) {
      void openSession(stored);
    } else if (stored) {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
      setSessionId(null);
    }
  }, [loadingSessions, sessions, sessionId, openSession]);

  async function createSession() {
    setChatMessages([]);
    setMemory({ summary: "", facts: [] });
    setSessionId(null);
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
    setNotice(null);
    composerRef.current?.focus();
  }

  useEffect(() => {
    if (loadingWorkspaces) return;
    void refreshDocuments();
  }, [loadingWorkspaces, refreshDocuments]);

  useEffect(() => {
    void refreshHealth();
    const healthTimer = window.setInterval(() => void refreshHealth(), 15000);
    return () => window.clearInterval(healthTimer);
  }, [refreshHealth]);

  useEffect(() => {
    applyTheme(resolveTheme(themeMode));
    storeThemeMode(themeMode);
  }, [themeMode]);

  // While following the OS, stay in step when it flips under us.
  useEffect(() => {
    if (themeMode !== "system") return;
    return watchSystemTheme(applyTheme);
  }, [themeMode]);

  const hasPending = documents.some(isActive);
  /**
   * Must be an interval, not a timeout: `hasPending` is a boolean, so it stays
   * `true` across refreshes and the effect would not re-run — a one-shot timer
   * fires exactly once and then polling dies, leaving the UI frozen mid-pipeline.
   */
  useEffect(() => {
    if (!hasPending) return;
    const timer = window.setInterval(() => void refreshDocuments(), 1800);
    return () => window.clearInterval(timer);
  }, [hasPending, refreshDocuments]);

  const readyCount = documents.filter((doc) => doc.status === "ready").length;
  const indexingCount = documents.filter(isActive).length;
  const chunkCount = documents.filter((doc) => doc.status === "ready").reduce((sum, doc) => sum + doc.chunkCount, 0);
  const activeDocuments = useMemo(() => documents.filter(isActive), [documents]);

  const filteredDocuments = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return documents.filter((doc) => !normalized || doc.filename.toLowerCase().includes(normalized));
  }, [documents, query]);

  async function handleFiles(files: FileList | File[]) {
    const file = Array.from(files)[0];
    if (!file) return;
    setNotice(null);
    setIsUploading(true);
    try {
      const result = await api.upload(file);
      // Three distinct outcomes: a real instant upload (nothing was processed), a
      // content match whose vectors came from another embedding model (queued for
      // re-embedding), or a brand new document.
      setNotice(
        result.reindexed
          ? {
              kind: "success",
              text: `「${result.document.filename}」内容已存在，但此前由其它 embedding 模型索引，已重新排队重建向量`,
            }
          : result.deduplicated
            ? { kind: "success", text: `「${result.document.filename}」内容重复，已秒传复用，未重复解析` }
            : { kind: "success", text: `${result.document.filename} 已加入索引队列` },
      );
      await refreshDocuments();
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "上传失败" });
    } finally {
      setIsUploading(false);
    }
  }

  /**
   * Switching the knowledge base keeps the open conversation: later turns ground
   * themselves in the new base while earlier ones keep the sources they used.
   */
  async function switchWorkspace(id: string) {
    const target = workspaces.find((item) => item.id === id);
    if (!target || id === activeWorkspaceId) return;
    setWorkspaceBusy(true);
    setNotice(null);
    setActiveWorkspaceId(id);
    workspace.setId(id);
    setDocuments([]);
    setLoadingDocuments(true);
    setViewing(null);
    setQuery("");
    try {
      if (sessionId) await api.setSessionWorkspace(sessionId, id);
      await Promise.all([refreshDocuments(), refreshSessions()]);
      setNotice({ kind: "success", text: `已切换到「${target.name}」，之后的回答只引用这个知识库` });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "切换知识库失败" });
    } finally {
      setWorkspaceBusy(false);
    }
  }

  async function addWorkspace(name: string) {
    setWorkspaceBusy(true);
    try {
      const { workspace: created } = await api.createWorkspace(name);
      setNotice({ kind: "success", text: `已创建「${created.name}」，可以先往里面传文档` });
      const list = await refreshWorkspaces();
      setActiveWorkspaceId(created.id);
      workspace.setId(created.id);
      setDocuments([]);
      setLoadingDocuments(true);
      await refreshDocuments();
      if (sessionId) await api.setSessionWorkspace(sessionId, created.id);
      void refreshSessions();
      if (!list.some((item) => item.id === created.id)) setWorkspaces(list);
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "创建知识库失败" });
    } finally {
      setWorkspaceBusy(false);
    }
  }

  async function deleteWorkspace(target: Workspace) {
    setRemoving(true);
    try {
      await api.removeWorkspace(target.id);
      const list = await refreshWorkspaces();
      await refreshSessions();
      if (activeWorkspaceId === target.id) {
        const next = list[0] ?? null;
        setActiveWorkspaceId(next?.id ?? null);
        if (next) {
          workspace.setId(next.id);
          setDocuments([]);
          setLoadingDocuments(true);
          await refreshDocuments();
        } else {
          workspace.setId("");
          setDocuments([]);
        }
      }
      setNotice({ kind: "success", text: `已删除「${target.name}」及其中的文档` });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "删除知识库失败" });
    } finally {
      setRemoving(false);
      setPendingRemoval(null);
    }
  }

  async function retryDocument(id: string) {
    try {
      await api.retry(id);
      setNotice({ kind: "success", text: "文档已重新加入索引队列" });
      await refreshDocuments();
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "重试失败" });
    }
  }

  async function removeDocument(doc: DocumentRecord) {
    setRemoving(true);
    try {
      await api.remove(doc.id);
      setNotice({ kind: "success", text: `已删除 ${doc.filename}` });
      setViewing((current) => (current?.id === doc.id ? null : current));
      await refreshDocuments();
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "删除失败" });
      await refreshDocuments();
    } finally {
      setRemoving(false);
      setPendingRemoval(null);
    }
  }

  async function removeSession(session: ChatSession) {
    setRemoving(true);
    try {
      await api.removeSession(session.id);
      if (sessionId === session.id) await createSession();
      await refreshSessions();
      setNotice({ kind: "success", text: "会话已删除" });
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "删除会话失败" });
    } finally {
      setRemoving(false);
      setPendingRemoval(null);
    }
  }

  async function confirmRemoval() {
    const pending = pendingRemoval;
    if (!pending) return;
    if (pending.kind === "document") await removeDocument(pending.document);
    else if (pending.kind === "workspace") await deleteWorkspace(pending.workspace);
    else await removeSession(pending.session);
  }

  const activeWorkspace = workspaces.find((item) => item.id === activeWorkspaceId) ?? null;

  async function submitRename(title: string) {
    const session = renaming;
    if (!session) return;
    try {
      await api.renameSession(session.id, title);
      setRenaming(null);
      await refreshSessions();
    } catch (error) {
      setNotice({ kind: "error", text: error instanceof Error ? error.message : "重命名失败" });
    }
  }

  function saveIdentity(input: { name: string; apiKey: string; llm: LlmConfig }) {
    identity.setUserName(input.name);
    identity.setLlm(input.llm);
    // An empty field on reopen means "keep the key I already stored".
    if (input.apiKey) identity.setKey(input.apiKey, input.llm.provider);
    setUserName(input.name);
    setLlmConfig(identity.getLlm());
    setSetupOpen(false);
    void refreshHealth();
    setNotice({ kind: "success", text: `已切换到 ${input.llm.provider} · ${input.llm.model}` });
  }

  async function sendQuestion(value = question) {
    const trimmed = value.trim();
    if (!trimmed || isSending) return;
    setChatMessages((current) => [...current, { id: crypto.randomUUID(), role: "user", content: trimmed }]);
    setQuestion("");
    setIsSending(true);
    setNotice(null);

    // The bubble is created before the first token so text can grow in place,
    // instead of the whole answer appearing at once when the request resolves.
    const assistantId = crypto.randomUUID();
    setChatMessages((current) => [...current, { id: assistantId, role: "assistant", content: "" }]);

    try {
      // The API owns conversation history: it appends both turns to the session.
      let streamed = "";
      const result = await api.chatStream(trimmed, sessionId ?? undefined, (text) => {
        streamed += text;
        setChatMessages((current) =>
          current.map((message) => (message.id === assistantId ? { ...message, content: streamed } : message)),
        );
      });
      const isNewSession = sessionId !== result.sessionId;
      setSessionId(result.sessionId);
      window.localStorage.setItem(SESSION_STORAGE_KEY, result.sessionId);
      setMemory({ summary: result.memory.summary, facts: result.memory.facts });
      // Final pass swaps in the authoritative text plus everything known only at the end.
      setChatMessages((current) =>
        current.map((message) =>
          message.id === assistantId
            ? {
                ...message,
                content: result.answer,
                sources: result.sources,
                retrievalCount: result.retrievalCount,
                reranked: result.reranked,
                rerankMode: result.rerankMode,
                candidateCount: result.candidateCount,
                provider: result.provider,
                model: result.model,
              }
            : message,
        ),
      );
      if (isNewSession) void refreshSessions();
    } catch (error) {
      setChatMessages((current) =>
        current.map((message) =>
          message.id === assistantId
            ? {
                ...message,
                content: error instanceof Error ? error.message : "请求失败，请稍后重试。",
                isError: true,
              }
            : message,
        ),
      );
    } finally {
      setIsSending(false);
      composerRef.current?.focus();
    }
  }

  function handleQuestionChange(value: string) {
    setQuestion(value);
    if (value) composerRef.current?.focus();
  }

  return (
    <div className="app-shell">
      <Sidebar
        documents={filteredDocuments}
        health={health}
        query={query}
        onQueryChange={setQuery}
        onFiles={handleFiles}
        isUploading={isUploading}
        onRefreshHealth={() => void refreshHealth()}
        statsProps={{ readyCount, chunkCount, indexingCount }}
        sessionProps={{
          sessions,
          activeId: sessionId,
          loading: loadingSessions,
          onSelect: (id) => void openSession(id),
          onCreate: () => void createSession(),
          onRename: (session) => setRenaming(session),
          onDelete: (session) => setPendingRemoval({ kind: "session", session }),
        }}
        listProps={{
          loading: loadingDocuments,
          query,
          onView: setViewing,
          onRetry: (id) => void retryDocument(id),
          onRemove: (doc) => setPendingRemoval({ kind: "document", document: doc }),
        }}
        workspaceProps={{
          workspaces,
          activeId: activeWorkspaceId,
          loading: loadingWorkspaces,
          busy: workspaceBusy || removing,
          onSwitch: (id) => void switchWorkspace(id),
          onCreate: (name) => void addWorkspace(name),
          onDelete: (target) => setPendingRemoval({ kind: "workspace", workspace: target }),
        }}
      />

      <main className="main-panel">
        <Topbar
          userName={userName}
          hasKey={identity.getKey(llmConfig.provider).length > 0}
          llm={llmConfig}
          onOpenSetup={() => setSetupOpen(true)}
          onRefresh={() => {
            void refreshDocuments();
            void refreshHealth();
          }}
          themeMode={themeMode}
          onThemeChange={setThemeMode}
        />

        <div className="main-content">
          {notice && <Notice notice={notice} onDismiss={() => setNotice(null)} />}

          <IndexingPipeline documents={activeDocuments} />

          <ChatPanel
            messages={chatMessages}
            question={question}
            isSending={isSending}
            readyCount={readyCount}
            loadingHistory={loadingHistory}
            sessionTitle={sessions.find((session) => session.id === sessionId)?.title ?? null}
            workspaceName={activeWorkspace?.name ?? null}
            memoryCount={memory.facts.length}
            hasSummary={memory.summary.length > 0}
            onQuestionChange={handleQuestionChange}
            onSend={(value) => void sendQuestion(value)}
            onClear={() => void createSession()}
            onOpenMemory={() => setMemoryOpen(true)}
            onOpenSource={setActiveSource}
            composerRef={composerRef}
          />
        </div>
      </main>

      {viewing && <DocumentViewer document={viewing} onClose={() => setViewing(null)} />}
      {activeSource && <SourceDrawer source={activeSource} onClose={() => setActiveSource(null)} />}
      {pendingRemoval?.kind === "document" && (
        <ConfirmDialog
          title="从知识库删除这份文档？"
          subtitle="删除后它就不再参与检索了。"
          target={{
            primary: pendingRemoval.document.filename,
            secondary: `${formatBytes(pendingRemoval.document.byteSize)} · ${pendingRemoval.document.chunkCount} 个分片`,
          }}
          consequences={[
            `向量库中的 ${pendingRemoval.document.chunkCount} 个分片会被一并移除`,
            "之后回答里的引用不会再指向这份文档",
            "此操作不可撤销，需要重新上传才能恢复",
          ]}
          busy={removing}
          onConfirm={() => void confirmRemoval()}
          onClose={() => {
            if (!removing) setPendingRemoval(null);
          }}
        />
      )}
      {pendingRemoval?.kind === "session" && (
        <ConfirmDialog
          title="删除这个会话？"
          subtitle="连同它的历史消息与长期记忆一起删除。"
          target={{
            primary: pendingRemoval.session.title,
            secondary: `${pendingRemoval.session.messageCount} 条消息 · 记忆 ${pendingRemoval.session.memoryCount} 条`,
          }}
          consequences={["该会话的全部问答记录会被清空", "为它沉淀的滚动摘要与长期事实也会一起消失", "此操作不可撤销"]}
          confirmLabel="删除会话"
          busy={removing}
          onConfirm={() => void confirmRemoval()}
          onClose={() => {
            if (!removing) setPendingRemoval(null);
          }}
        />
      )}
      {pendingRemoval?.kind === "workspace" && (
        <ConfirmDialog
          title="删除这个知识库？"
          subtitle="它下面的所有文档和向量都会被清除。"
          target={{
            primary: pendingRemoval.workspace.name,
            secondary: `${pendingRemoval.workspace.documentCount} 份文档 · ${pendingRemoval.workspace.readyCount} 已就绪`,
          }}
          consequences={[
            "该知识库内所有文档的向量会从 Qdrant 移除",
            "引用过这些文档的历史回答会失去对应来源",
            "此操作不可撤销，需要重新上传文档才能恢复",
          ]}
          confirmLabel="删除知识库"
          busy={removing}
          onConfirm={() => void confirmRemoval()}
          onClose={() => {
            if (!removing) setPendingRemoval(null);
          }}
        />
      )}
      {renaming && (
        <RenameDialog
          title="重命名会话"
          initialValue={renaming.title}
          placeholder="给会话起个名字"
          onSave={(title) => void submitRename(title)}
          onClose={() => setRenaming(null)}
        />
      )}
      {setupOpen && (
        <SetupDialog
          initialName={userName}
          llm={llmConfig}
          keyFor={(provider) => identity.getKey(provider)}
          serverKeyReady={health?.services.deepseek_config === "ok"}
          canSkip={userName.length > 0 || health?.services.deepseek_config === "ok"}
          onSave={saveIdentity}
          onClose={() => setSetupOpen(false)}
        />
      )}
      {memoryOpen && (
        <MemoryPanel
          session={sessions.find((session) => session.id === sessionId) ?? null}
          summary={memory.summary}
          facts={memory.facts}
          onClose={() => setMemoryOpen(false)}
        />
      )}
    </div>
  );
}
