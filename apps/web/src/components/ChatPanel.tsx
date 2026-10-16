import type { ChatSource } from "@rag/contracts";
import {
  ArrowUp,
  Bot,
  BrainCircuit,
  CircleHelp,
  Database,
  FileUp,
  LoaderCircle,
  MessageSquareText,
  Paperclip,
  Plus,
  Send,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef } from "react";
import type { ChatMessage } from "../types";
import { MessageBubble } from "./MessageBubble";

const suggestions = [
  "总结我上传的文档主要讲了什么",
  "查找文档中最重要的规则，并说明来源",
  "哪些问题在当前知识库里还没有明确答案？",
];

/** How close to the bottom still counts as "following the conversation". */
const NEAR_BOTTOM_PX = 120;

interface ChatPanelProps {
  messages: ChatMessage[];
  question: string;
  isSending: boolean;
  readyCount: number;
  loadingHistory: boolean;
  sessionTitle: string | null;
  /** Knowledge base the next answer will be grounded in. */
  workspaceName: string | null;
  memoryCount: number;
  hasSummary: boolean;
  onQuestionChange: (value: string) => void;
  onSend: (value?: string) => void;
  onClear: () => void;
  onOpenMemory: () => void;
  onOpenSource: (source: ChatSource) => void;
  composerRef: React.RefObject<HTMLTextAreaElement | null>;
}

export function ChatPanel({
  messages,
  question,
  isSending,
  readyCount,
  loadingHistory,
  sessionTitle,
  workspaceName,
  memoryCount,
  hasSummary,
  onQuestionChange,
  onSend,
  onClear,
  onOpenMemory,
  onOpenSource,
  composerRef,
}: ChatPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  /**
   * Whether the reader is still following the bottom of the thread. Kept in a ref
   * because it is written by scroll events and read by the effect below: the flag
   * must reflect where the user *was* before new content grew the page, otherwise
   * anyone reading history gets yanked back down on every token.
   */
  const pinnedToBottom = useRef(true);

  function handleThreadScroll(): void {
    const thread = scrollRef.current;
    if (!thread) return;
    pinnedToBottom.current = thread.scrollHeight - thread.scrollTop - thread.clientHeight < NEAR_BOTTOM_PX;
  }

  /**
   * `messages` is an intentional dependency even though the body only reads the
   * DOM: the effect must re-run whenever rendered content grows, and during
   * streaming the only trace of a new token is a taller thread.
   */
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run on new content
  useEffect(() => {
    const thread = scrollRef.current;
    if (!thread || !pinnedToBottom.current) return;
    // While tokens are arriving this runs many times a second: smooth scrolling
    // would queue animations and visibly lag behind the text.
    thread.scrollTo({ top: thread.scrollHeight, behavior: isSending ? "auto" : "smooth" });
  }, [messages, isSending]);

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      onSend();
    }
  }

  return (
    <section className="chat-card">
      <div className="chat-header">
        <div className="chat-title-icon">
          <MessageSquareText size={19} />
        </div>
        <div className="chat-heading">
          <h2>{sessionTitle ?? "新的对话"}</h2>
          <span>
            <span className="health-dot online" /> 基于已索引资料回答
            {messages.length > 0 && <> · 已记录 {messages.length} 条消息</>}
          </span>
          {workspaceName && (
            <span className="chat-scope" title="当前回答依据的知识库">
              <Database size={12} /> {workspaceName}
            </span>
          )}
        </div>
        <div className="chat-header-right">
          <button type="button" className="memory-chip" onClick={onOpenMemory} title="查看长期记忆">
            <BrainCircuit size={14} />
            <span>记忆 {memoryCount}</span>
            {hasSummary && <i className="memory-chip-dot" />}
          </button>
          <div className="secure-label">
            <ShieldCheck size={14} /> Source grounded
          </div>
          <button type="button" className="icon-button" onClick={onClear} title="新建对话">
            <Plus size={15} />
          </button>
        </div>
      </div>

      <div className="chat-thread" ref={scrollRef} onScroll={handleThreadScroll}>
        {loadingHistory ? (
          <div className="session-empty">正在载入会话历史…</div>
        ) : messages.length === 0 ? (
          <WelcomeState readyCount={readyCount} onPick={onQuestionChange} />
        ) : (
          <div className="messages-list">
            {messages.map((message) => (
              <MessageBubble key={message.id} message={message} onOpenSource={onOpenSource} />
            ))}
            {isSending && <ThinkingIndicator />}
          </div>
        )}
      </div>

      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
      >
        <div className="composer-topline">
          <span>
            <Paperclip size={13} /> 已连接 {readyCount} 份文档
          </span>
          <span>Enter 发送 · Shift + Enter 换行</span>
        </div>
        <textarea
          ref={composerRef}
          value={question}
          onChange={(event) => onQuestionChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="向你的知识库提问…"
          rows={2}
          maxLength={4000}
          aria-label="输入你的问题"
        />
        <div className="composer-bottom">
          <div className="composer-hint">
            <CircleHelp size={13} />
            答案仅基于当前检索到的资料
          </div>
          <button className="send-button" type="submit" disabled={!question.trim() || isSending}>
            <span>{isSending ? "处理中" : "发送问题"}</span>
            {isSending ? <LoaderCircle size={15} className="spin" /> : <Send size={15} />}
          </button>
        </div>
      </form>
    </section>
  );
}

function WelcomeState({ readyCount, onPick }: { readyCount: number; onPick: (value: string) => void }) {
  return (
    <div className="welcome-state">
      <div className="welcome-orbit">
        <div className="welcome-orbit-core">
          <Sparkles size={26} />
        </div>
        <span className="orbit-dot dot-a" />
        <span className="orbit-dot dot-b" />
        <span className="orbit-dot dot-c" />
      </div>
      <div className="welcome-label">YOUR KNOWLEDGE, CONNECTED</div>
      <h3>今天想了解什么？</h3>
      <p>我会检索你上传的文档，再根据找到的资料回答，并附上引用来源。</p>
      {readyCount === 0 && (
        <div className="empty-knowledge-tip">
          <FileUp size={15} />
          先从左侧上传一份文档，索引完成后即可提问。
        </div>
      )}
      <div className="suggestion-list">
        {suggestions.map((item, index) => (
          <button type="button" key={item} className="suggestion-chip" onClick={() => onPick(item)}>
            <span className={`suggestion-symbol symbol-${index}`}>
              <Sparkles size={13} />
            </span>
            {item}
            <ArrowUp size={13} />
          </button>
        ))}
      </div>
    </div>
  );
}

function ThinkingIndicator() {
  return (
    <div className="message assistant-message">
      <div className="assistant-avatar">
        <Bot size={17} />
      </div>
      <div className="message-content">
        <div className="thinking-line">
          <span className="thinking-dots">
            <i />
            <i />
            <i />
          </span>
          <span>正在检索知识库并重排片段…</span>
        </div>
        <div className="retrieval-progress">
          <span />
          <span />
          <span />
        </div>
      </div>
    </div>
  );
}
