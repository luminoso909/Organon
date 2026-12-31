import { useEffect, useRef, useState } from "react";
import {
  Copy,
  Database,
  Lightbulb,
  MessageSquare,
  Send,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { streamSSE } from "@/api/client";
import { MarkdownRenderer } from "@/components/document/MarkdownRenderer";
import { useCourseStore } from "@/stores/courseStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import type { ChatMessage } from "@/types/api";

interface ChatPanelProps {
  activeCourseId: string | null;
}

export function ChatPanel({ activeCourseId }: ChatPanelProps) {
  const pendingChatRefs = useWorkspaceStore((s) => s.pendingChatRefs);
  const removeChatReference = useWorkspaceStore((s) => s.removeChatReference);
  const clearChatReferences = useWorkspaceStore((s) => s.clearChatReferences);
  const focusBlock = useWorkspaceStore((s) => s.focusBlock);
  const courses = useCourseStore((s) => s.courses);
  const createIdea = useCourseStore((s) => s.createIdea);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [useKb, setUseKb] = useState(true);
  const [streaming, setStreaming] = useState(false);
  const [aiMenu, setAiMenu] = useState<{ x: number; y: number; text: string } | null>(null);
  const [excerptToast, setExcerptToast] = useState<string | null>(null);

  const listEndRef = useRef<HTMLDivElement | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, streaming]);

  useEffect(() => {
    const close = () => {
      const sel = window.getSelection()?.toString().trim() ?? "";
      if (!sel) setAiMenu(null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, []);

  const activeCourse = courses.find((c) => c.id === activeCourseId) ?? null;

  const resolveChapterTitle = (chapterId: string): string => {
    const found = activeCourse?.chapters.find((c) => c.id === chapterId);
    return found ? `${found.chapter_number}. ${found.title}` : "章节文档";
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = input.trim();
    if (!text || streaming) return;

    const refs = [...pendingChatRefs];
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: text,
      references: refs,
      created_at: new Date().toISOString(),
    };
    const assistantId = `a-${Date.now() + 1}`;
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      created_at: new Date().toISOString(),
    };

    const history = [...messages, userMsg];
    setMessages([...history, assistantMsg]);
    setInput("");
    clearChatReferences();
    setStreaming(true);

    let bufferedDelta = "";
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const flushDelta = () => {
      flushTimer = null;
      if (!bufferedDelta) return;
      const chunk = bufferedDelta;
      bufferedDelta = "";
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + chunk } : m))
      );
    };

    const controller = new AbortController();
    chatAbortRef.current = controller;
    try {
      await streamSSE(
        "/api/chat/stream",
        {
          course_id: activeCourseId,
          messages: history.map((m) => ({ role: m.role, content: m.content })),
          references: refs,
          use_kb: useKb,
        },
        (evt) => {
          const data = (
            evt.data && typeof evt.data === "object" ? evt.data : {}
          ) as Record<string, unknown>;
          if (evt.event === "delta") {
            const deltaText =
              typeof data.delta === "string"
                ? data.delta
                : typeof evt.data === "string"
                ? evt.data
                : "";
            if (deltaText) {
              bufferedDelta += deltaText;
              if (!flushTimer) {
                flushTimer = setTimeout(flushDelta, 60);
              }
            }
          } else if (evt.event === "error") {
            if (flushTimer) clearTimeout(flushTimer);
            flushDelta();
            const errMsg = String(data.message ?? (typeof evt.data === "string" ? evt.data : "请求出错"));
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, content: `⚠️ ${errMsg}` } : m
              )
            );
          } else if (evt.event === "done") {
            if (flushTimer) clearTimeout(flushTimer);
            flushDelta();
          }
        },
        controller.signal
      );
    } catch (err) {
      if (flushTimer) clearTimeout(flushTimer);
      flushDelta();
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        return;
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId ? { ...m, content: `⚠️ 请求失败: ${String(err)}` } : m
        )
      );
    } finally {
      if (chatAbortRef.current === controller) chatAbortRef.current = null;
      if (flushTimer) clearTimeout(flushTimer);
      flushDelta();
      setStreaming(false);
    }
  };

  const handleAssistantMouseUp = () => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? "";
    if (!text || !sel || sel.rangeCount === 0) {
      setAiMenu(null);
      return;
    }
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    const x = Math.max(16, Math.min(rect.left + rect.width / 2 - 96, window.innerWidth - 210));
    const y = rect.top > 56 ? rect.top - 44 : rect.bottom + 8;
    setAiMenu({ x, y, text });
  };

  const handleExcerptToIdeas = async (quoteText: string) => {
    if (!activeCourseId) {
      setExcerptToast("请先在左侧选择或创建一门课程");
      setTimeout(() => setExcerptToast(null), 2200);
      return;
    }
    await createIdea(activeCourseId, {
      source_type: "chat",
      quote_text: quoteText,
      content_md: quoteText,
    });
    setExcerptToast("已摘录到当前课程「想法」");
    setTimeout(() => setExcerptToast(null), 2000);
  };

  return (
    <div className="h-full w-full flex flex-col min-h-0 relative">
      {/* Unified Right-Dock Sub-Panel Header (aligned with 想法与解法) */}
      <div
        className="min-h-[44px] px-3.5 py-2 border-b flex items-center justify-between gap-2 shrink-0 select-none"
        style={{ background: "var(--org-surface-subtle)" }}
      >
        <div className="flex items-center gap-2 min-w-0 text-sm font-semibold">
          <MessageSquare className="w-4 h-4 shrink-0" style={{ color: "var(--org-accent)" }} />
          <span className="truncate">{activeCourse ? activeCourse.title : "全局伴读"}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setUseKb((v) => !v)}
            title="问答时附带挂载知识库检索"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer transition-colors"
            style={{
              background: useKb ? "var(--org-accent-soft)" : "var(--org-surface)",
              borderColor: useKb ? "var(--org-accent-ring)" : "var(--org-border)",
              color: useKb ? "var(--org-accent)" : "var(--org-muted)",
            }}
          >
            <Database className="w-3.5 h-3.5" />
            RAG
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => setMessages([])}
              title="清空对话"
              className="org-icon-btn w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer"
              style={{ background: "var(--org-surface)" }}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3.5 space-y-3">
        {messages.length === 0 && (
          <div
            className="h-full flex flex-col items-center justify-center text-center px-4 space-y-2"
            style={{ color: "var(--org-muted)" }}
          >
            <p className="text-sm font-medium">划选左侧正文后点击「引用」即可精准带锚点提问</p>
            <p className="text-xs opacity-85 leading-relaxed">
              AI 回复支持反向点击定位回原文，划选回复段落可直接摘录进课程「想法」
            </p>
          </div>
        )}

        {messages.map((m) => (
          <div
            key={m.id}
            onMouseUp={m.role === "assistant" ? handleAssistantMouseUp : undefined}
            className={`rounded-xl px-3.5 py-3 text-sm border ${
              m.role === "user" ? "ml-4" : "mr-2"
            }`}
            style={{
              background:
                m.role === "user" ? "var(--org-accent-soft)" : "var(--org-surface-subtle)",
              borderColor:
                m.role === "user" ? "var(--org-accent-ring)" : "var(--org-border)",
            }}
          >
            {m.references && m.references.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-2">
                {m.references.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() =>
                      focusBlock(
                        r.chapter_id,
                        r.block_id,
                        r.chapter_title || resolveChapterTitle(r.chapter_id),
                        r.course_id || activeCourseId || undefined,
                        r.quote_text
                      )
                    }
                    title={`点击定位到原文：${r.quote_text}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs max-w-full cursor-pointer transition-colors hover:underline"
                    style={{
                      background: "var(--org-surface)",
                      color: "var(--org-accent)",
                      border: "1px solid var(--org-border)",
                    }}
                  >
                    ↗ <span className="truncate max-w-[200px]">{r.quote_text}</span>
                  </button>
                ))}
              </div>
            )}

            {m.role === "user" ? (
              <div className="whitespace-pre-wrap leading-relaxed">{m.content}</div>
            ) : (
              <MarkdownRenderer
                content={m.content || (streaming ? "_思考中..._" : "")}
                className="text-sm"
                onClickRef={(chId, blkId) =>
                  focusBlock(chId, blkId, resolveChapterTitle(chId), activeCourseId ?? undefined)
                }
              />
            )}
          </div>
        ))}
        <div ref={listEndRef} />
      </div>

      {/* Pending Quote Chips (clickable to jump to exact passage & flash-highlight) */}
      {pendingChatRefs.length > 0 && (
        <div
          className="px-3.5 py-2 border-t flex flex-wrap gap-1.5 shrink-0"
          style={{ background: "var(--org-bg)" }}
        >
          {pendingChatRefs.map((ref) => (
            <div
              key={ref.id}
              className="inline-flex items-center rounded-full text-xs border max-w-full transition-all hover:brightness-95"
              style={{
                background: "var(--org-accent-soft)",
                borderColor: "var(--org-accent-ring)",
                color: "var(--org-accent)",
              }}
            >
              <button
                type="button"
                onClick={() =>
                  focusBlock(
                    ref.chapter_id,
                    ref.block_id,
                    ref.chapter_title || resolveChapterTitle(ref.chapter_id),
                    ref.course_id || activeCourseId || undefined,
                    ref.quote_text
                  )
                }
                title={`点击跳转到原文对应位置：${ref.quote_text}`}
                className="inline-flex items-center gap-1 pl-2.5 pr-1 py-0.5 cursor-pointer max-w-full text-left hover:underline"
              >
                <span className="truncate max-w-[200px]">引用：{ref.quote_text}</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  removeChatReference(ref.id);
                }}
                title="移除引用"
                className="pr-2 pl-0.5 py-0.5 cursor-pointer opacity-70 hover:opacity-100"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={handleSend}
        className="p-3 border-t flex items-end gap-2 shrink-0"
        style={{ background: "var(--org-surface)" }}
      >
        <textarea
          rows={2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
          placeholder="追问概念、公式推导..."
          className="flex-1 px-3 py-2 rounded-xl border text-sm outline-none focus:border-[var(--org-accent)] resize-none"
          style={{ background: "var(--org-surface-subtle)" }}
        />
        {streaming ? (
          <button
            type="button"
            onClick={() => chatAbortRef.current?.abort()}
            className="p-2.5 rounded-xl border cursor-pointer shrink-0 transition-opacity hover:opacity-85"
            style={{
              background: "var(--org-accent-soft)",
              borderColor: "var(--org-accent-ring)",
              color: "var(--org-accent)",
            }}
            title="取消生成"
          >
            <Square className="w-4 h-4 fill-current" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!input.trim()}
            className="p-2.5 rounded-xl cursor-pointer disabled:opacity-40 shrink-0"
            style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
            title="发送"
          >
            <Send className="w-4 h-4" />
          </button>
        )}
      </form>

      {/* AI Reply Floating Selection Toolbar (appears directly above selection) */}
      {aiMenu && (
        <div
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          style={{
            position: "fixed",
            left: aiMenu.x,
            top: aiMenu.y,
            background: "var(--org-surface)",
          }}
          className="z-50 inline-flex items-center gap-0.5 rounded-xl border shadow-lg px-1.5 py-1 text-xs"
        >
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(aiMenu.text);
              setAiMenu(null);
            }}
            className="px-2.5 py-1 rounded-lg hover:bg-[var(--org-hover)] cursor-pointer inline-flex items-center gap-1.5"
          >
            <Copy className="w-3.5 h-3.5 opacity-70" />
            复制
          </button>
          <span className="w-px h-4" style={{ background: "var(--org-border)" }} />
          <button
            type="button"
            onClick={() => {
              handleExcerptToIdeas(aiMenu.text);
              setAiMenu(null);
            }}
            className="px-2.5 py-1 rounded-lg hover:bg-[var(--org-hover)] cursor-pointer inline-flex items-center gap-1.5"
          >
            <Lightbulb className="w-3.5 h-3.5 opacity-70" />
            摘录到想法
          </button>
        </div>
      )}

      {excerptToast && (
        <div
          className="absolute bottom-16 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-full text-[11px] shadow-md border"
          style={{
            background: "var(--org-surface)",
            color: "var(--org-accent)",
            borderColor: "var(--org-accent-ring)",
          }}
        >
          {excerptToast}
        </div>
      )}
    </div>
  );
}
