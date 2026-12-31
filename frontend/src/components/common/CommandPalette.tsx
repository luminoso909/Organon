import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Database,
  FileText,
  GraduationCap,
  Library,
  ListChecks,
  NotebookPen,
  Search,
  Settings,
  Timer,
  User,
} from "lucide-react";
import { apiFetch } from "@/api/client";
import type { UnifiedAnnotationItem } from "@/components/annotations/AnnotationsPanel";
import { useCourseStore } from "@/stores/courseStore";
import { useFocusStore } from "@/stores/focusStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";

interface PaletteItem {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  keywords?: string;
  icon: typeof Search;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onSelectCourse: (courseId: string) => void;
}

export function CommandPalette({ open, onClose, onSelectCourse }: CommandPaletteProps) {
  const courses = useCourseStore((s) => s.courses);
  const kbDocs = useCourseStore((s) => s.kbDocs);
  const questions = useCourseStore((s) => s.questions);

  const openTab = useWorkspaceStore((s) => s.openTab);
  const focusBlock = useWorkspaceStore((s) => s.focusBlock);
  const revealRightDockPanel = useWorkspaceStore((s) => s.revealRightDockPanel);

  const focusRunning = useFocusStore((s) => s.running);
  const toggleFocus = useFocusStore((s) => s.toggleRunning);

  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const [annotations, setAnnotations] = useState<UnifiedAnnotationItem[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIdx(0);
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 20);
    apiFetch<UnifiedAnnotationItem[]>("/api/ideas")
      .then((list) => setAnnotations(list))
      .catch(() => {});
    return () => window.clearTimeout(focusTimer);
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    if (!open) return [];
    const list: PaletteItem[] = [
      {
        id: "act:focus",
        group: "快捷操作",
        title: focusRunning ? "暂停专注计时" : "开启专注计时",
        subtitle: "专注胶囊",
        icon: Timer,
        onSelect: () => toggleFocus(),
      },
      {
        id: "act:annotations",
        group: "快捷操作",
        title: "打开右侧批注栏",
        subtitle: "简略 / 详细双视图",
        icon: NotebookPen,
        onSelect: () => revealRightDockPanel("annotations"),
      },
      {
        id: "nav:courses",
        group: "页面导航",
        title: "课程",
        icon: GraduationCap,
        onSelect: () => openTab({ id: "courses", kind: "courses", title: "课程" }),
      },
      {
        id: "nav:kb",
        group: "页面导航",
        title: "知识库",
        icon: Database,
        onSelect: () => openTab({ id: "kb", kind: "kb", title: "知识库" }),
      },
      {
        id: "nav:library",
        group: "页面导航",
        title: "资料库",
        icon: Library,
        onSelect: () => openTab({ id: "library", kind: "library", title: "资料库" }),
      },
      {
        id: "nav:problems",
        group: "页面导航",
        title: "练习题库",
        icon: ListChecks,
        onSelect: () => openTab({ id: "problems", kind: "problems", title: "练习题库" }),
      },
      {
        id: "nav:notes",
        group: "页面导航",
        title: "笔记（跨项目批注聚合）",
        icon: NotebookPen,
        onSelect: () => openTab({ id: "notes", kind: "notes", title: "笔记" }),
      },
      {
        id: "nav:private",
        group: "页面导航",
        title: "个人（专注与热力图）",
        icon: User,
        onSelect: () => openTab({ id: "private", kind: "private", title: "个人" }),
      },
      {
        id: "nav:settings",
        group: "页面导航",
        title: "设置",
        icon: Settings,
        onSelect: () => openTab({ id: "settings", kind: "settings", title: "设置" }),
      },
    ];

    for (const c of courses) {
      list.push({
        id: `course:${c.id}`,
        group: "学习项目",
        title: c.title,
        subtitle: c.brief || `${c.chapters.length} 章`,
        icon: GraduationCap,
        onSelect: () => onSelectCourse(c.id),
      });
      for (const ch of c.chapters) {
        list.push({
          id: `chapter:${ch.id}`,
          group: "章节",
          title: `${ch.chapter_number}. ${ch.title}`,
          subtitle: c.title,
          icon: FileText,
          onSelect: () =>
            openTab({
              id: `chapter:${ch.id}`,
              kind: "chapter",
              title: `${ch.chapter_number}. ${ch.title}`,
              courseId: c.id,
              chapterId: ch.id,
            }),
        });
      }
    }

    for (const q of questions) {
      list.push({
        id: `question:${q.id}`,
        group: q.status === "wrong" ? "错题" : "练习题",
        title: q.title,
        subtitle: q.status === "wrong" ? "错题 · 点击跳转" : `难度 ${q.difficulty}`,
        icon: ListChecks,
        onSelect: () => {
          useCourseStore.setState({ questionJump: q.id, selectedQuestionId: q.id });
          openTab({ id: "problems", kind: "problems", title: "练习题库" });
        },
      });
    }

    for (const doc of kbDocs) {
      list.push({
        id: `kbdoc:${doc.id}`,
        group: "知识库文档",
        title: doc.title,
        subtitle: doc.category_name || "未分类",
        icon: BookOpen,
        onSelect: () =>
          openTab({
            id: `kb-doc:${doc.id}`,
            kind: "kb-doc",
            title: doc.title,
            docId: doc.id,
          }),
      });
    }

    for (const a of annotations) {
      list.push({
        id: `anno:${a.id}`,
        group: "批注",
        title: a.quote_text || a.content_md || "批注",
        keywords: a.content_md,
        subtitle: `${a.course_title}${a.chapter_title ? ` · ${a.chapter_title}` : ""}`,
        icon: NotebookPen,
        onSelect: () => {
          if (a.chapter_id && a.block_id) {
            focusBlock(a.chapter_id, a.block_id, a.chapter_title, a.course_id, a.quote_text, a.anchor?.start_offset);
          } else {
            openTab({ id: "notes", kind: "notes", title: "笔记" });
          }
        },
      });
    }

    return list;
  }, [
    courses,
    kbDocs,
    questions,
    annotations,
    focusRunning,
    toggleFocus,
    revealRightDockPanel,
    openTab,
    open,
    onSelectCourse,
    focusBlock,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems.slice(0, 18);
    return allItems
      .filter(
        (it) =>
          it.title.toLowerCase().includes(q) ||
          (it.subtitle ?? "").toLowerCase().includes(q) ||
          (it.keywords ?? "").toLowerCase().includes(q) ||
          it.group.toLowerCase().includes(q)
      )
      .slice(0, 24);
  }, [allItems, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  if (!open) return null;

  const runSelected = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.onSelect();
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex items-start justify-center pt-[14vh] px-4 bg-black/40 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-xl rounded-2xl border shadow-2xl overflow-hidden"
        style={{ background: "var(--org-surface)" }}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b">
          <Search className="w-4 h-4 shrink-0" style={{ color: "var(--org-muted)" }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                runSelected(filtered[activeIdx]);
              }
            }}
            placeholder="搜索项目、章节、批注、错题、知识库或快捷命令..."
            className="flex-1 bg-transparent text-sm outline-none"
          />
          <kbd
            className="text-[11px] font-mono px-1.5 py-0.5 rounded border"
            style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
          >
            ESC
          </kbd>
        </div>

        <div className="max-h-[52vh] overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: "var(--org-muted)" }}>
              未找到匹配结果
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === activeIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => runSelected(item)}
                  className="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-left text-xs cursor-pointer transition-colors"
                  style={{
                    background: active ? "var(--org-accent-soft)" : "transparent",
                    color: active ? "var(--org-accent)" : "var(--org-fg)",
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0 opacity-80" />
                    <div className="min-w-0">
                      <div className="font-medium truncate">{item.title}</div>
                      {item.subtitle && (
                        <div className="text-[11px] truncate opacity-75">{item.subtitle}</div>
                      )}
                    </div>
                  </div>
                  <span
                    className="text-[10px] px-2 py-0.5 rounded-full shrink-0"
                    style={{
                      background: "var(--org-surface-subtle)",
                      color: "var(--org-muted)",
                    }}
                  >
                    {item.group}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
