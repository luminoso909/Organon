import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { apiFetch } from "@/api/client";
import { MarkdownRenderer } from "@/components/document/MarkdownRenderer";
import { confirmAction } from "@/stores/confirmStore";
import { useCourseStore } from "@/stores/courseStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";

export interface UnifiedAnnotationItem {
  id: string;
  course_id: string;
  course_title: string;
  chapter_id: string | null;
  chapter_title: string;
  chapter_number: number;
  block_id: string | null;
  source_type: string;
  quote_text: string;
  anchor?: { start_offset: number } | null;
  content_md: string;
  created_at: string;
  updated_at: string;
}

const SOURCE_LABELS: Record<string, string> = {
  document: "讲义",
  pdf: "PDF",
  webpage: "网页",
  question: "错题",
  chat: "伴读",
};

interface AnnotationsPanelProps {
  mode?: "dock" | "page";
  searchQuery?: string;
  courseFilterId?: string;
  onCountChange?: (count: number) => void;
  onClearSearch?: () => void;
}

export function AnnotationsPanel({
  mode = "dock",
  searchQuery = "",
  courseFilterId = "__all__",
  onCountChange,
  onClearSearch,
}: AnnotationsPanelProps) {
  const activeCourseId = useCourseStore((s) => s.activeCourseId);
  const ideasByCourse = useCourseStore((s) => s.ideasByCourse);
  const updateIdea = useCourseStore((s) => s.updateIdea);
  const deleteIdea = useCourseStore((s) => s.deleteIdea);
  const focusBlock = useWorkspaceStore((s) => s.focusBlock);

  const [items, setItems] = useState<UnifiedAnnotationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [scope, setScope] = useState<"current" | "all">(
    mode === "dock" && activeCourseId ? "current" : "all"
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<UnifiedAnnotationItem[]>("/api/ideas");
      setItems(data);
      onCountChange?.(data.length);
    } catch {
      // Ignore transient load errors
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  }, [onCountChange]);

  // Reload whenever course-level ideas change (create/edit/delete from ChapterView or Chat)
  const ideasVersionKey = useMemo(
    () =>
      Object.entries(ideasByCourse)
        .map(([cid, list]) => `${cid}:${list.length}:${list[0]?.updated_at ?? ""}`)
        .join("|"),
    [ideasByCourse]
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll, ideasVersionKey]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (mode === "dock" && scope === "current" && activeCourseId) {
        if (item.course_id !== activeCourseId) return false;
      }
      if (mode === "page" && courseFilterId !== "__all__" && item.course_id !== courseFilterId) {
        return false;
      }
      if (!q) return true;
      const hay = `${item.quote_text} ${item.content_md} ${item.course_title} ${item.chapter_title}`.toLowerCase();
      return hay.includes(q);
    });
  }, [items, mode, scope, activeCourseId, courseFilterId, searchQuery]);

  const handleJump = (item: UnifiedAnnotationItem) => {
    if (!item.chapter_id || !item.block_id) return;
    const chLabel = item.chapter_number
      ? `${item.chapter_number}. ${item.chapter_title}`
      : item.chapter_title || "章节";
    focusBlock(item.chapter_id, item.block_id, chLabel, item.course_id, item.quote_text, item.anchor?.start_offset);
  };

  const handleSaveEdit = async (item: UnifiedAnnotationItem) => {
    setSavingId(item.id);
    try {
      await updateIdea(item.course_id, item.id, editDraft);
      setEditingId(null);
      await loadAll();
    } finally {
      setSavingId(null);
    }
  };

  const handleDelete = async (item: UnifiedAnnotationItem) => {
    const ok = await confirmAction({
      title: "删除批注",
      description: "确认删除这条批注记录？",
      confirmLabel: "删除",
      danger: true,
    });
    if (!ok) return;
    await deleteIdea(item.course_id, item.id);
    await loadAll();
  };

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* Toolbar: Scope + Compact/Detailed Dual-View Switcher */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 shrink-0 ${
          mode === "dock" ? "px-3 py-2 border-b" : "pb-3"
        }`}
        style={{ background: mode === "dock" ? "var(--org-surface-subtle)" : "transparent" }}
      >
        <div className="flex items-center gap-1.5 text-xs">
          {mode === "dock" && (
            <>
              <button
                type="button"
                onClick={() => setScope("current")}
                className="px-2 py-1 rounded-lg border cursor-pointer"
                style={{
                  background: scope === "current" ? "var(--org-accent-soft)" : "var(--org-surface)",
                  borderColor: scope === "current" ? "var(--org-accent)" : "var(--org-border)",
                  color: scope === "current" ? "var(--org-accent)" : "var(--org-muted)",
                }}
              >
                当前项目
              </button>
              <button
                type="button"
                onClick={() => setScope("all")}
                className="px-2 py-1 rounded-lg border cursor-pointer"
                style={{
                  background: scope === "all" ? "var(--org-accent-soft)" : "var(--org-surface)",
                  borderColor: scope === "all" ? "var(--org-accent)" : "var(--org-border)",
                  color: scope === "all" ? "var(--org-accent)" : "var(--org-muted)",
                }}
              >
                全部 ({items.length})
              </button>
            </>
          )}
          {mode === "page" && (
            <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
              {!hasLoaded ? "正在加载批注..." : `共 ${filtered.length} 条批注节点`}
            </span>
          )}
        </div>

        {mode === "dock" && (
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            title="刷新批注"
            className="p-1.5 rounded-lg border cursor-pointer hover:border-[var(--org-accent)]"
            style={{ background: "var(--org-surface)" }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        )}
      </div>

      {/* Annotations List — unified detailed card format, clamped to max 3 lines */}
      <div
        className={`flex-1 min-h-0 overflow-y-auto ${
          mode === "dock" ? "p-3 space-y-2.5" : "space-y-3"
        }`}
      >
        {!hasLoaded ? (
          <div
            className="rounded-2xl border border-dashed px-5 py-10 flex items-center justify-center gap-2 text-xs"
            style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
          >
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>正在加载批注...</span>
          </div>
        ) : filtered.length === 0 ? (
          <div
            className="rounded-2xl border border-dashed px-5 py-10 text-center text-xs space-y-2"
            style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
          >
            {items.length > 0 &&
            (Boolean(searchQuery.trim()) ||
              (mode === "page" && courseFilterId !== "__all__") ||
              (mode === "dock" && scope === "current" && Boolean(activeCourseId))) ? (
              <>
                <div className="font-medium" style={{ color: "var(--org-fg)" }}>
                  未找到匹配的批注
                </div>
                <div>当前搜索或筛选条件下没有匹配记录。</div>
                {mode === "page" && onClearSearch ? (
                  <button
                    type="button"
                    onClick={onClearSearch}
                    className="inline-flex items-center px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)]"
                    style={{ background: "var(--org-surface-subtle)", color: "var(--org-fg)" }}
                  >
                    清除搜索
                  </button>
                ) : mode === "dock" && scope === "current" ? (
                  <button
                    type="button"
                    onClick={() => setScope("all")}
                    className="inline-flex items-center px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)]"
                    style={{ background: "var(--org-surface-subtle)", color: "var(--org-fg)" }}
                  >
                    查看全部项目批注
                  </button>
                ) : null}
              </>
            ) : (
              <>
                <div className="font-medium" style={{ color: "var(--org-fg)" }}>
                  暂无批注节点
                </div>
                <div>在讲义正文划词记想法，或在伴读中摘录内容后，将实时沉淀至此。</div>
              </>
            )}
          </div>
        ) : (
          filtered.map((item) => {
            const isEditing = editingId === item.id;
            return (
              <div
                key={item.id}
                className="rounded-xl border p-3.5 space-y-2.5"
                style={{ background: "var(--org-surface)" }}
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="px-1.5 py-0.5 rounded font-medium shrink-0"
                      style={{ background: "var(--org-accent-soft)", color: "var(--org-accent)" }}
                    >
                      {SOURCE_LABELS[item.source_type] ?? item.source_type}
                    </span>
                    <span className="truncate" style={{ color: "var(--org-muted)" }}>
                      {item.course_title}
                      {item.chapter_title ? ` · ${item.chapter_title}` : ""}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {item.chapter_id && item.block_id && (
                      <button
                        type="button"
                        onClick={() => handleJump(item)}
                        title="跳转到原文锚点"
                        className="p-1 rounded hover:bg-[var(--org-hover)] cursor-pointer opacity-70 hover:opacity-100"
                      >
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(item.id);
                        setEditDraft(item.content_md);
                      }}
                      title="编辑批注"
                      className="p-1 rounded hover:bg-[var(--org-hover)] cursor-pointer opacity-70 hover:opacity-100"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(item)}
                      title="删除批注"
                      className="p-1 rounded hover:bg-[var(--org-hover)] cursor-pointer opacity-70 hover:opacity-100 hover:text-red-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {item.quote_text && (
                  <blockquote
                    className="text-xs px-2.5 py-1.5 rounded-lg border-l-2 leading-relaxed"
                    style={{
                      background: "var(--org-surface-subtle)",
                      borderColor: "var(--org-accent)",
                      color: "var(--org-muted)",
                    }}
                  >
                    <p className="line-clamp-3">{item.quote_text}</p>
                  </blockquote>
                )}

                {isEditing ? (
                  <div className="space-y-2">
                    <textarea
                      rows={3}
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border text-xs outline-none focus:border-[var(--org-accent)] resize-y"
                      style={{ background: "var(--org-bg)" }}
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="px-2.5 py-1 rounded-lg border text-xs cursor-pointer inline-flex items-center gap-1"
                      >
                        <X className="w-3 h-3" />
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={savingId === item.id}
                        onClick={() => void handleSaveEdit(item)}
                        className="px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer inline-flex items-center gap-1"
                        style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                      >
                        <Save className="w-3 h-3" />
                        保存
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="text-xs line-clamp-3">
                    <MarkdownRenderer content={item.content_md || "_（无批注正文）_"} />
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
