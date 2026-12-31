import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  Bookmark,
  BookOpen,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Filter,
  FolderOpen,
  LayoutList,
  ListChecks,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { MarkdownRenderer } from "@/components/document/MarkdownRenderer";
import { DOCK_DRAG_MIME } from "@/components/layout/RightDock";
import { GenerateQuestionsModal } from "@/components/problems/GenerateQuestionsModal";
import {
  QuestionAnswerPanel,
  QuestionIdeaPanel,
  QuestionInteractivePanel,
} from "@/components/problems/QuestionSubPanels";
import { confirmAction } from "@/stores/confirmStore";
import { useCourseStore } from "@/stores/courseStore";
import {
  useWorkspaceStore,
  type QuestionPanelPlacement,
} from "@/stores/workspaceStore";
import type {
  QuestionDifficulty,
  QuestionType,
  QuestionUnitItem,
} from "@/types/api";

const ACTIVE_QUESTION_TYPES: QuestionType[] = [
  "choice",
  "calculation",
  "short_answer",
  "essay",
  "interactive",
  "code",
  "proof",
  "feynman",
  "synthesis",
];

const TYPE_LABELS: Record<QuestionType, string> = {
  choice: "选择",
  calculation: "计算",
  short_answer: "简答",
  essay: "论述",
  interactive: "交互",
  code: "代码",
  proof: "推导",
  feynman: "费曼反问",
  synthesis: "综合",
  problem: "计算",
  creative: "综合",
};

const DIFF_LABELS: Record<QuestionDifficulty, string> = {
  easy: "Easy",
  medium: "Medium",
  hard: "Hard",
  expert: "Expert",
};

const STATUS_LABELS: Record<"todo" | "mastered" | "wrong", string> = {
  todo: "未做",
  mastered: "掌握",
  wrong: "错题",
};

const DIFF_SORT_ORDER: Record<string, number> = {
  easy: 0,
  medium: 1,
  hard: 2,
  expert: 3,
};

const STATUS_SORT_ORDER: Record<string, number> = {
  todo: 0,
  wrong: 1,
  mastered: 2,
};

const SOURCE_LABELS: Record<string, string> = {
  rag: "教材 RAG",
  llm: "AI 原创",
  hybrid: "RAG + AI 混合",
};

const PLACEMENT_SHORT: Record<QuestionPanelPlacement, string> = {
  inline: "题干下方",
  "side-top": "题干右侧上方",
  "side-bottom": "题干右侧下方",
  "side-tab": "题干右侧标签栏",
  "right-dock-top": "工作台右侧栏上方",
  "right-dock-bottom": "工作台右侧栏下方",
  tab: "独立主标签页",
};

function isSidePlacement(p: QuestionPanelPlacement): boolean {
  return p === "side-top" || p === "side-bottom" || p === "side-tab";
}

function triggerMarkdownDownload(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function escapeHtmlForPrint(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function triggerPdfPrint(title: string, markdown: string) {
  const safeTitle = escapeHtmlForPrint(title.replace(/\.md$/i, ""));
  const bodyHtml = escapeHtmlForPrint(markdown)
    .replace(/^### (.+)$/gm, "<h3>$1</h3>")
    .replace(/^## (.+)$/gm, "<h2>$1</h2>")
    .replace(/^# (.+)$/gm, "<h1>$1</h1>")
    .replace(/^---$/gm, "<hr/>")
    .replace(/\n/g, "<br/>");
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument ?? iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    return;
  }
  doc.open();
  doc.write(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <style>
    @page { margin: 18mm; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      color: #1f2328;
      line-height: 1.7;
      font-size: 13px;
      white-space: normal;
      word-break: break-word;
    }
    h1 { font-size: 20px; border-bottom: 1px solid #d0d7de; padding-bottom: 6px; margin: 16px 0 10px; }
    h2 { font-size: 16px; margin: 16px 0 8px; }
    h3 { font-size: 14px; margin: 12px 0 6px; }
    hr { border: 0; border-top: 1px solid #d0d7de; margin: 14px 0; }
  </style>
</head>
<body>${bodyHtml}</body>
</html>`);
  doc.close();
  window.setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      window.setTimeout(() => {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      }, 1000);
    }
  }, 120);
}

interface ProblemsViewProps {
  chapterId?: string;
  courseId?: string;
}

export function ProblemsView({
  chapterId: scopedChapterId,
  courseId: scopedCourseId,
}: ProblemsViewProps = {}) {
  const isChapterScoped = Boolean(scopedChapterId);
  const courses = useCourseStore((s) => s.courses);
  const chaptersById = useCourseStore((s) => s.chaptersById);
  const loadChapter = useCourseStore((s) => s.loadChapter);
  const chapterQuizJob = useCourseStore((s) =>
    scopedChapterId ? s.quizJobsByChapter[scopedChapterId] : undefined
  );
  const questions = useCourseStore((s) => s.questions);
  const questionJump = useCourseStore((s) => s.questionJump);
  const selectedQuestionId = useCourseStore((s) => s.selectedQuestionId);
  const setSelectedQuestionId = useCourseStore((s) => s.setSelectedQuestionId);
  const loadQuestions = useCourseStore((s) => s.loadQuestions);
  const refreshQuestionsFromDisk = useCourseStore((s) => s.refreshQuestionsFromDisk);
  const openLocalFolder = useCourseStore((s) => s.openLocalFolder);
  const updateQuestion = useCourseStore((s) => s.updateQuestion);
  const regenerateQuestion = useCourseStore((s) => s.regenerateQuestion);
  const exportQuestionsMarkdown = useCourseStore((s) => s.exportQuestionsMarkdown);
  const deleteQuestion = useCourseStore((s) => s.deleteQuestion);
  const deleteQuestionsBatch = useCourseStore((s) => s.deleteQuestionsBatch);

  const openTab = useWorkspaceStore((s) => s.openTab);
  const ideaPlacement = useWorkspaceStore((s) => s.questionIdeaPlacement);
  const answerPlacement = useWorkspaceStore((s) => s.questionAnswerPlacement);
  const interactivePlacement = useWorkspaceStore((s) => s.questionInteractivePlacement);
  const setQuestionPanelPlacement = useWorkspaceStore((s) => s.setQuestionPanelPlacement);
  const draggingDockPanel = useWorkspaceStore((s) => s.draggingDockPanel);
  const setDraggingDockPanel = useWorkspaceStore((s) => s.setDraggingDockPanel);

  const [courseFilter, setCourseFilter] = useState<string>("__all__");
  const [chapterFilter, setChapterFilter] = useState<string>("__all__");
  const [roundFilter, setRoundFilter] = useState<string>("__all__");
  const [diffFilter, setDiffFilter] = useState<string>("__all__");
  const [typeFilter, setTypeFilter] = useState<string>("__all__");
  const [statusFilter, setStatusFilter] = useState<string>("__all__");
  const [sortBy, setSortBy] = useState<"default" | "difficulty" | "type" | "status">("default");
  const [openMenu, setOpenMenu] = useState<null | "round" | "filter" | "sort">(null);
  const [filterSubmenu, setFilterSubmenu] = useState<null | "type" | "difficulty" | "status">(null);
  const toolbarMenuRef = useRef<HTMLDivElement | null>(null);
  const [flaggedOnly, setFlaggedOnly] = useState(false);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (toolbarMenuRef.current && !toolbarMenuRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
        setFilterSubmenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenMenu(null);
        setFilterSubmenu(null);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [openMenu]);
  const [keyword, setKeyword] = useState("");
  const [globalViewMode, setGlobalViewMode] = useState<"by-chapter" | "all">("by-chapter");
  const [collapsedCourseIds, setCollapsedCourseIds] = useState<Record<string, boolean>>({});
  const [quizModalOpen, setQuizModalOpen] = useState(false);
  const [quizReplaceRound, setQuizReplaceRound] = useState<number | null>(null);

  const chapterDetail = scopedChapterId ? chaptersById[scopedChapterId] ?? null : null;
  const scopedCourse = useMemo(() => {
    if (!isChapterScoped) return null;
    if (scopedCourseId) {
      const hit = courses.find((c) => c.id === scopedCourseId);
      if (hit) return hit;
    }
    return courses.find((c) => c.chapters.some((ch) => ch.id === scopedChapterId)) ?? null;
  }, [isChapterScoped, scopedCourseId, scopedChapterId, courses]);

  const scopedChapterSummary = useMemo(() => {
    if (!scopedChapterId || !scopedCourse) return null;
    return scopedCourse.chapters.find((ch) => ch.id === scopedChapterId) ?? null;
  }, [scopedChapterId, scopedCourse]);

  useEffect(() => {
    if (scopedChapterId && !chaptersById[scopedChapterId]) {
      loadChapter(scopedChapterId).catch(() => {});
    }
  }, [scopedChapterId, chaptersById, loadChapter]);

  const scopedQuestions = useMemo(() => {
    if (!scopedChapterId) return questions;
    return questions.filter((q) => q.chapter_id === scopedChapterId);
  }, [questions, scopedChapterId]);

  // Resizable & collapsible left master question list (min 220px, max 520px, persisted)
  const [listCollapsed, setListCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("organon.problems.listCollapsed") === "true";
    } catch {
      return false;
    }
  });
  const [showSelectAllLabel, setShowSelectAllLabel] = useState<boolean>(() => !listCollapsed);
  const toggleListCollapsed = () => {
    setListCollapsed((prev) => {
      const next = !prev;
      if (next) setShowSelectAllLabel(false);
      try {
        window.localStorage.setItem("organon.problems.listCollapsed", String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };
  const [listWidth, setListWidth] = useState<number>(() => {
    try {
      const raw = Number(window.localStorage.getItem("organon.problems.listWidth"));
      if (Number.isFinite(raw) && raw >= 220 && raw <= 520) return Math.round(raw);
    } catch {
      // Ignore
    }
    return 320;
  });
  const masterListRef = useRef<HTMLDivElement | null>(null);

  // Only reveal the "全选" text label once the list panel has expanded to a comfortable width
  useEffect(() => {
    if (listCollapsed) {
      setShowSelectAllLabel(false);
      return;
    }
    const el = masterListRef.current;
    if (!el) return;
    const sync = () => setShowSelectAllLabel(el.getBoundingClientRect().width >= 150);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [listCollapsed]);
  const workspaceRowRef = useRef<HTMLDivElement | null>(null);

  // Resizable right side column inside Problem Detail (when idea / answer / interactive uses side-*)
  const [sideWidthPct, setSideWidthPct] = useState(44);
  const [sideSplitPct, setSideSplitPct] = useState(46);
  const [activeSideTab, setActiveSideTab] = useState<"idea" | "answer" | "interactive">("idea");
  const [detailDropZone, setDetailDropZone] = useState<
    "inline" | "side-top" | "side-bottom" | "side-tab" | null
  >(null);

  const detailContainerRef = useRef<HTMLDivElement | null>(null);
  const detailScrollRef = useRef<HTMLDivElement | null>(null);
  const sideColRef = useRef<HTMLDivElement | null>(null);
  const exportBtnRef = useRef<HTMLButtonElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Multi-select checkboxes + smart Select All / Deselect All state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  // Export popover state (viewport-clamped fixed positioning so narrow panes never clip it)
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportMenuPos, setExportMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [exportIncludeAnswers, setExportIncludeAnswers] = useState(true);
  const [exportIncludeIdeas, setExportIncludeIdeas] = useState(true);
  const [exporting, setExporting] = useState(false);

  // Single-question regenerate & inline edit state
  const [regenOpen, setRegenOpen] = useState(false);
  const [regenInstruction, setRegenInstruction] = useState("");
  const [regenDifficulty, setRegenDifficulty] = useState<QuestionDifficulty>("medium");
  const [regenType, setRegenType] = useState<QuestionType>("calculation");
  const [regeneratingId, setRegeneratingId] = useState<string | null>(null);

  const [editingQuestion, setEditingQuestion] = useState(false);
  const [editDraft, setEditDraft] = useState<{
    title: string;
    difficulty: QuestionDifficulty;
    question_type: QuestionType;
    stem_md: string;
    answer_md: string;
    interactive_html: string;
  } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set(scopedQuestions.map((q) => q.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [scopedQuestions]);

  useEffect(() => {
    loadQuestions().catch(() => {});
  }, [loadQuestions]);

  const availableChapters = useMemo(() => {
    if (isChapterScoped) return [];
    const map = new Map<string, { id: string; num: number; title: string }>();
    for (const q of scopedQuestions) {
      if (courseFilter !== "__all__" && q.course_id !== courseFilter) continue;
      if (!q.chapter_id) continue;
      if (!map.has(q.chapter_id)) {
        map.set(q.chapter_id, {
          id: q.chapter_id,
          num: q.chapter_number,
          title: q.chapter_title || `第 ${q.chapter_number} 章`,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.num - b.num);
  }, [isChapterScoped, scopedQuestions, courseFilter]);

  const availableRounds = useMemo(() => {
    const set = new Set<number>();
    for (const q of scopedQuestions) {
      if (!isChapterScoped) {
        if (courseFilter !== "__all__" && q.course_id !== courseFilter) continue;
        if (chapterFilter !== "__all__" && q.chapter_id !== chapterFilter) continue;
      }
      set.add(q.round_number);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [isChapterScoped, scopedQuestions, courseFilter, chapterFilter]);

  useEffect(() => {
    if (
      chapterFilter !== "__all__" &&
      !availableChapters.some((c) => c.id === chapterFilter)
    ) {
      setChapterFilter("__all__");
    }
  }, [availableChapters, chapterFilter]);

  useEffect(() => {
    if (roundFilter !== "__all__" && !availableRounds.includes(Number(roundFilter))) {
      setRoundFilter("__all__");
    }
  }, [availableRounds, roundFilter]);

  const filteredQuestions = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    const list = scopedQuestions.filter((q) => {
      if (!isChapterScoped) {
        if (courseFilter !== "__all__" && q.course_id !== courseFilter) return false;
        if (chapterFilter !== "__all__" && q.chapter_id !== chapterFilter) return false;
      }
      if (roundFilter !== "__all__" && q.round_number !== Number(roundFilter)) return false;
      if (diffFilter !== "__all__" && q.difficulty !== diffFilter) return false;
      if (typeFilter !== "__all__" && q.question_type !== typeFilter) return false;
      if (statusFilter !== "__all__" && q.status !== statusFilter) return false;
      if (flaggedOnly && !q.flagged) return false;
      if (kw) {
        const hay = `${q.title} ${q.course_title} ${q.chapter_title ?? ""} ${q.knowledge_points.join(" ")}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    if (sortBy === "default") return list;
    return [...list].sort((a, b) => {
      if (sortBy === "difficulty") {
        return (DIFF_SORT_ORDER[a.difficulty] ?? 99) - (DIFF_SORT_ORDER[b.difficulty] ?? 99);
      }
      if (sortBy === "type") {
        const ia = ACTIVE_QUESTION_TYPES.indexOf(a.question_type as QuestionType);
        const ib = ACTIVE_QUESTION_TYPES.indexOf(b.question_type as QuestionType);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      }
      if (sortBy === "status") {
        return (STATUS_SORT_ORDER[a.status] ?? 99) - (STATUS_SORT_ORDER[b.status] ?? 99);
      }
      return 0;
    });
  }, [
    isChapterScoped,
    scopedQuestions,
    courseFilter,
    chapterFilter,
    roundFilter,
    diffFilter,
    typeFilter,
    statusFilter,
    flaggedOnly,
    keyword,
    sortBy,
  ]);

  const selectedQuestion: QuestionUnitItem | null = useMemo(() => {
    if (filteredQuestions.length === 0) return null;
    return filteredQuestions.find((q) => q.id === selectedQuestionId) ?? filteredQuestions[0];
  }, [filteredQuestions, selectedQuestionId]);

  useEffect(() => {
    if (questionJump) {
      if (isChapterScoped) return;
      setGlobalViewMode("all");
      setCourseFilter("__all__");
      setChapterFilter("__all__");
      setRoundFilter("__all__");
      setDiffFilter("__all__");
      setTypeFilter("__all__");
      setStatusFilter("__all__");
      setKeyword("");
      setFlaggedOnly(false);
      useCourseStore.setState({ selectedQuestionId: questionJump, questionJump: null });
      return;
    }
    if (selectedQuestion && selectedQuestion.id !== selectedQuestionId) {
      setSelectedQuestionId(selectedQuestion.id);
    }
  }, [questionJump, isChapterScoped, selectedQuestion, selectedQuestionId, setSelectedQuestionId]);

  useEffect(() => {
    setEditingQuestion(false);
    setEditDraft(null);
    setRegenOpen(false);
    if (detailScrollRef.current) {
      detailScrollRef.current.scrollTop = 0;
    }
    if (selectedQuestion) {
      setRegenDifficulty(selectedQuestion.difficulty);
      setRegenType(selectedQuestion.question_type);
    }
  }, [selectedQuestion?.id]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        exportMenuRef.current?.contains(target) ||
        exportBtnRef.current?.contains(target)
      ) {
        return;
      }
      setExportMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExportMenuOpen(false);
    };
    const onResize = () => setExportMenuOpen(false);
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
  }, [exportMenuOpen]);

  const handleToggleExportMenu = () => {
    if (exportMenuOpen) {
      setExportMenuOpen(false);
      return;
    }
    const rect = exportBtnRef.current?.getBoundingClientRect();
    if (rect) {
      const menuW = 192;
      const menuH = 160;
      const left = Math.max(8, Math.min(rect.right - menuW, window.innerWidth - menuW - 8));
      const top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - menuH - 8));
      setExportMenuPos({ top, left });
    }
    setExportMenuOpen(true);
  };

  const hasAnySelected = selectedIds.size > 0;

  const handleToggleSelectAllOrNone = () => {
    if (hasAnySelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredQuestions.map((q) => q.id)));
    }
  };

  const handleToggleOneSelect = (qid: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(qid)) next.delete(qid);
      else next.add(qid);
      return next;
    });
  };

  const handleDeleteOne = async (q: QuestionUnitItem) => {
    const ok = await confirmAction({
      title: "删除练习题",
      description: `确认永久删除题目「${q.title}」？若所在第 ${q.round_number} 轮删除后为空，后续轮次序号会自动顺延更新。`,
      confirmLabel: "确认删除此题",
      danger: true,
    });
    if (!ok) return;
    setError(null);
    setNotice(null);
    try {
      await deleteQuestion(q.id);
      setNotice(`已删除题目「${q.title}」，如该轮已空则后续轮次已自动顺延更新。`);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleDeleteSelected = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    const ok = await confirmAction({
      title: "批量删除已选题目",
      description: `确认永久删除已勾选的 ${ids.length} 道练习题？相关章节的轮次序号会自动紧凑重排，此操作不可撤销。`,
      confirmLabel: `删除这 ${ids.length} 题`,
      danger: true,
    });
    if (!ok) return;
    setError(null);
    setNotice(null);
    try {
      const deleted = await deleteQuestionsBatch(ids);
      setSelectedIds(new Set());
      setNotice(`已批量删除 ${deleted} 道题目，相关章节轮次已自动重排。`);
    } catch (err) {
      setError(String(err));
    }
  };

  const regenAbortRef = useRef<AbortController | null>(null);

  const handleRegenerateCurrent = async () => {
    if (!selectedQuestion) return;
    regenAbortRef.current?.abort();
    const controller = new AbortController();
    regenAbortRef.current = controller;
    setRegeneratingId(selectedQuestion.id);
    setError(null);
    setNotice(null);
    try {
      const updated = await regenerateQuestion(
        selectedQuestion.id,
        {
          instruction: regenInstruction.trim(),
          difficulty: regenDifficulty,
          question_type: regenType,
        },
        controller.signal
      );
      setRegenOpen(false);
      setRegenInstruction("");
      setNotice(`已重新生成「${updated.title}」，${updated.review?.verified === true ? "核验通过" : "待复核"}。`);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        return;
      }
      setError(String(err));
    } finally {
      if (regenAbortRef.current === controller) regenAbortRef.current = null;
      setRegeneratingId(null);
    }
  };

  const handleStartEditQuestion = () => {
    if (!selectedQuestion) return;
    const stem = selectedQuestion.blocks.find((b) => b.type === "stem")?.content ?? "";
    const answer = selectedQuestion.blocks.find((b) => b.type === "answer")?.content ?? "";
    const inter = selectedQuestion.blocks.find((b) => b.type === "interactive")?.content ?? "";
    setEditDraft({
      title: selectedQuestion.title,
      difficulty: selectedQuestion.difficulty,
      question_type: selectedQuestion.question_type,
      stem_md: stem,
      answer_md: answer,
      interactive_html: inter,
    });
    setEditingQuestion(true);
    setRegenOpen(false);
  };

  const handleSaveEditQuestion = async () => {
    if (!selectedQuestion || !editDraft) return;
    setSavingEdit(true);
    setError(null);
    try {
      await updateQuestion(selectedQuestion.id, {
        title: editDraft.title,
        difficulty: editDraft.difficulty,
        question_type: editDraft.question_type,
        stem_md: editDraft.stem_md,
        answer_md: editDraft.answer_md,
        interactive_html:
          editDraft.question_type === "interactive" ? editDraft.interactive_html : "",
      });
      setEditingQuestion(false);
      setEditDraft(null);
      setNotice("题目修改已保存并同步到本地文件夹。");
    } catch (err) {
      setError(String(err));
    } finally {
      setSavingEdit(false);
    }
  };

  const resolveDefaultExportScope = (): "single" | "selected" | "round" | "chapter" | "all" => {
    if (selectedIds.size > 0) return "selected";
    if (activeChapterIdForRound && roundFilter !== "__all__") return "round";
    if (activeChapterIdForRound || scopedChapterId) return "chapter";
    if (selectedQuestion && isChapterScoped) return "single";
    return "all";
  };

  const handleExport = async (
    scope: "single" | "selected" | "round" | "chapter" | "all",
    override?: {
      question_id?: string;
      chapter_id?: string;
      round_number?: number;
      format?: "markdown" | "pdf";
    }
  ) => {
    const fmt = override?.format ?? "markdown";
    setExporting(true);
    setExportMenuOpen(false);
    setError(null);
    setNotice(null);
    try {
      const targetChapterId =
        override?.chapter_id ??
        scopedChapterId ??
        (chapterFilter !== "__all__" ? chapterFilter : selectedQuestion?.chapter_id ?? undefined);
      const targetRound =
        override?.round_number ??
        (roundFilter !== "__all__"
          ? Number(roundFilter)
          : selectedQuestion?.round_number ?? undefined);

      const res = await exportQuestionsMarkdown({
        scope,
        question_id: override?.question_id ?? selectedQuestion?.id,
        question_ids: scope === "selected" ? Array.from(selectedIds) : undefined,
        course_id:
          scope === "all" && courseFilter !== "__all__" ? courseFilter : undefined,
        chapter_id: scope === "round" || scope === "chapter" ? targetChapterId : undefined,
        round_number: scope === "round" ? targetRound : undefined,
        include_answers: exportIncludeAnswers,
        include_ideas: exportIncludeIdeas,
      });
      if (res.count === 0) {
        setError("当前导出范围内暂无可导出的题目。");
        return;
      }
      if (fmt === "pdf") {
        triggerPdfPrint(res.filename, res.markdown);
        setNotice(`已准备 ${res.count} 道题目的 PDF 打印视图，请在打印弹窗中选择「存储为 PDF」。`);
      } else {
        triggerMarkdownDownload(res.filename, res.markdown);
        setNotice(`已导出 ${res.count} 道题目至 Markdown（${res.filename}）。`);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setExporting(false);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await refreshQuestionsFromDisk();
      setNotice(
        `练习题库已同步本地目录（清理失效 ${res.removed_count} 题，导入新题 ${res.imported_count} 题）`
      );
    } catch (err) {
      setError(String(err));
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpen = async (type: "questions_root" | "question", id?: string) => {
    setError(null);
    try {
      await openLocalFolder(type, id);
    } catch (err) {
      setError(String(err));
    }
  };

  // Drag-and-drop support right inside Problem Detail (drag 想法/答案/交互 to right-top, right-bottom, right-tab, or inline)
  const isDraggingQuestionSubPanel =
    draggingDockPanel === "question-idea" ||
    draggingDockPanel === "question-answer" ||
    draggingDockPanel === "question-interactive";

  const handleDetailDragOver = (e: React.DragEvent) => {
    if (!isDraggingQuestionSubPanel) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = detailContainerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const rx = (e.clientX - rect.left) / rect.width;
    const ry = (e.clientY - rect.top) / rect.height;
    if (rx < 0.56) {
      setDetailDropZone("inline");
    } else if (ry < 0.35) {
      setDetailDropZone("side-top");
    } else if (ry > 0.65) {
      setDetailDropZone("side-bottom");
    } else {
      setDetailDropZone("side-tab");
    }
  };

  const handleDetailDrop = (e: React.DragEvent) => {
    const raw = draggingDockPanel || e.dataTransfer.getData(DOCK_DRAG_MIME);
    if (
      raw !== "question-idea" &&
      raw !== "question-answer" &&
      raw !== "question-interactive"
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const panelKey: "idea" | "answer" | "interactive" =
      raw === "question-idea"
        ? "idea"
        : raw === "question-answer"
        ? "answer"
        : "interactive";
    const zone = detailDropZone ?? "side-top";
    setQuestionPanelPlacement(panelKey, zone);
    if (zone === "side-tab") setActiveSideTab(panelKey);
    setDetailDropZone(null);
    setDraggingDockPanel(null);
  };

  const startResizeMasterList = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const rowEl = workspaceRowRef.current;
    const listEl = masterListRef.current;
    if (!rowEl || !listEl) return;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = listEl.getBoundingClientRect().width;
    const rowW = rowEl.getBoundingClientRect().width;
    const minW = 220;
    const maxW = Math.max(minW, Math.min(520, Math.floor(rowW - 260)));
    let latest = startW;
    let rafId = 0;
    let finished = false;
    document.body.classList.add("org-resizing-col");

    const onMove = (ev: PointerEvent) => {
      latest = Math.round(Math.max(minW, Math.min(maxW, startW + (ev.clientX - startX))));
      if (!rafId) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          if (masterListRef.current) masterListRef.current.style.width = `${latest}px`;
        });
      }
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      try {
        if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      document.body.classList.remove("org-resizing-col");
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", finish);
      target.removeEventListener("pointercancel", finish);
      target.removeEventListener("lostpointercapture", finish);
      setListWidth(latest);
      try {
        window.localStorage.setItem("organon.problems.listWidth", String(latest));
      } catch {
        // Ignore
      }
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", finish);
    target.addEventListener("pointercancel", finish);
    target.addEventListener("lostpointercapture", finish);
  };

  const startResizeSideColumn = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const container = detailContainerRef.current;
    if (!container) return;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const rect = container.getBoundingClientRect();
    let latest = sideWidthPct;
    let rafId = 0;
    let finished = false;
    document.body.classList.add("org-resizing-col");

    const onMove = (ev: PointerEvent) => {
      if (rect.width > 0) {
        const rightPct = ((rect.right - ev.clientX) / rect.width) * 100;
        latest = Math.max(25, Math.min(68, rightPct));
        if (!rafId) {
          rafId = window.requestAnimationFrame(() => {
            rafId = 0;
            if (sideColRef.current) sideColRef.current.style.width = `${latest}%`;
          });
        }
      }
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      try {
        if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      document.body.classList.remove("org-resizing-col");
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", finish);
      target.removeEventListener("pointercancel", finish);
      target.removeEventListener("lostpointercapture", finish);
      setSideWidthPct(latest);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", finish);
    target.addEventListener("pointercancel", finish);
    target.addEventListener("lostpointercapture", finish);
  };

  const startResizeSideVertical = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const col = sideColRef.current;
    if (!col) return;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const rect = col.getBoundingClientRect();
    let latest = sideSplitPct;
    let finished = false;
    document.body.classList.add("org-resizing-row");

    const onMove = (ev: PointerEvent) => {
      if (rect.height > 0) {
        latest = Math.max(22, Math.min(78, ((ev.clientY - rect.top) / rect.height) * 100));
        setSideSplitPct(latest);
      }
    };
    const finish = () => {
      if (finished) return;
      finished = true;
      try {
        if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      document.body.classList.remove("org-resizing-row");
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", finish);
      target.removeEventListener("pointercancel", finish);
      target.removeEventListener("lostpointercapture", finish);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", finish);
    target.addEventListener("pointercancel", finish);
    target.addEventListener("lostpointercapture", finish);
  };

  const stemBlock = selectedQuestion?.blocks.find((b) => b.type === "stem");
  const sourceMode = String(selectedQuestion?.extra_meta?.source_mode ?? "");
  const sourceCitations = Array.isArray(selectedQuestion?.extra_meta?.source_citations)
    ? (selectedQuestion?.extra_meta?.source_citations as string[])
    : [];

  type SidePanelKey = "idea" | "answer" | "interactive";
  const ideaInSide = isSidePlacement(ideaPlacement);
  const answerInSide = isSidePlacement(answerPlacement);
  const interactiveInSide = isSidePlacement(interactivePlacement);
  const sidePanels: Array<{ key: SidePanelKey; label: string; placement: QuestionPanelPlacement }> = [
    ...(interactiveInSide
      ? [{ key: "interactive" as const, label: "作答区", placement: interactivePlacement }]
      : []),
    ...(ideaInSide
      ? [{ key: "idea" as const, label: "笔记", placement: ideaPlacement }]
      : []),
    ...(answerInSide
      ? [{ key: "answer" as const, label: "解答", placement: answerPlacement }]
      : []),
  ];
  const showSideColumn = sidePanels.length > 0;
  const sideTopPanels = sidePanels.filter((p) => p.placement === "side-top");
  const sideBottomPanels = sidePanels.filter((p) => p.placement === "side-bottom");
  const useSideVerticalSplit =
    sideTopPanels.length === 1 && sideBottomPanels.length === 1 && sidePanels.length === 2;
  const useSideTabs = showSideColumn && !useSideVerticalSplit && sidePanels.length > 1;
  const resolvedActiveSideTab: SidePanelKey = sidePanels.some((p) => p.key === activeSideTab)
    ? activeSideTab
    : sidePanels[0]?.key ?? "idea";

  const renderSideSubPanel = (key: SidePanelKey) => {
    if (!selectedQuestion) return null;
    if (key === "interactive") {
      return (
        <QuestionInteractivePanel
          question={selectedQuestion}
          placement={interactivePlacement}
          onChangePlacement={(p) => setQuestionPanelPlacement("interactive", p)}
          compact
          fillHeight
        />
      );
    }
    if (key === "idea") {
      return (
        <QuestionIdeaPanel
          question={selectedQuestion}
          placement={ideaPlacement}
          onChangePlacement={(p) => setQuestionPanelPlacement("idea", p)}
          compact
          fillHeight
        />
      );
    }
    return (
      <QuestionAnswerPanel
        question={selectedQuestion}
        placement={answerPlacement}
        onChangePlacement={(p) => setQuestionPanelPlacement("answer", p)}
        compact
        fillHeight
      />
    );
  };

  const scopedChapterNum =
    chapterDetail?.chapter_number ??
    scopedChapterSummary?.chapter_number ??
    scopedQuestions[0]?.chapter_number ??
    0;
  const scopedChapterTitle =
    chapterDetail?.title ??
    scopedChapterSummary?.title ??
    scopedQuestions[0]?.chapter_title ??
    "章节题库";
  const activeChapterIdForRound =
    scopedChapterId ?? (chapterFilter !== "__all__" ? chapterFilter : null);

  const chapterRoundCounts = useMemo(() => {
    if (!isChapterScoped) return [] as Array<{ round: number; count: number }>;
    const map = new Map<number, number>();
    for (const q of scopedQuestions) {
      map.set(q.round_number, (map.get(q.round_number) ?? 0) + 1);
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([round, count]) => ({ round, count }));
  }, [isChapterScoped, scopedQuestions]);

  const targetRoundForRegen: number | null = useMemo(() => {
    if (!isChapterScoped) return null;
    if (roundFilter !== "__all__") return Number(roundFilter);
    if (selectedQuestion) return selectedQuestion.round_number;
    if (chapterRoundCounts.length > 0) {
      return chapterRoundCounts[chapterRoundCounts.length - 1].round;
    }
    return null;
  }, [isChapterScoped, roundFilter, selectedQuestion, chapterRoundCounts]);

  const courseChapterCatalog = useMemo(() => {
    if (isChapterScoped) return [];
    const kw = keyword.trim().toLowerCase();
    const byChapter = new Map<string, QuestionUnitItem[]>();
    const unlinkedByCourse = new Map<string, QuestionUnitItem[]>();
    for (const q of questions) {
      if (q.chapter_id) {
        const list = byChapter.get(q.chapter_id) ?? [];
        list.push(q);
        byChapter.set(q.chapter_id, list);
      } else {
        const list = unlinkedByCourse.get(q.course_id) ?? [];
        list.push(q);
        unlinkedByCourse.set(q.course_id, list);
      }
    }

    return courses
      .map((course) => {
        const chapters = course.chapters
          .map((ch) => {
            const qs = byChapter.get(ch.id) ?? [];
            const roundMap = new Map<number, number>();
            let mastered = 0;
            let wrong = 0;
            for (const q of qs) {
              roundMap.set(q.round_number, (roundMap.get(q.round_number) ?? 0) + 1);
              if (q.status === "mastered") mastered += 1;
              else if (q.status === "wrong") wrong += 1;
            }
            const rounds = Array.from(roundMap.entries())
              .sort((a, b) => a[0] - b[0])
              .map(([round, count]) => ({ round, count }));
            return {
              id: ch.id,
              chapter_number: ch.chapter_number,
              title: ch.title,
              status: ch.status,
              total: qs.length,
              mastered,
              wrong,
              rounds,
              questions: qs,
            };
          })
          .filter((ch) => {
            if (!kw) return true;
            if (course.title.toLowerCase().includes(kw)) return true;
            if (ch.title.toLowerCase().includes(kw)) return true;
            return ch.questions.some(
              (q) =>
                q.title.toLowerCase().includes(kw) ||
                q.knowledge_points.some((k) => k.toLowerCase().includes(kw))
            );
          });

        const totalQuestions =
          chapters.reduce((sum, ch) => sum + ch.total, 0) +
          (unlinkedByCourse.get(course.id)?.length ?? 0);
        const totalMastered = chapters.reduce((sum, ch) => sum + ch.mastered, 0);
        const totalWrong = chapters.reduce((sum, ch) => sum + ch.wrong, 0);
        const chaptersWithQuiz = chapters.filter((ch) => ch.total > 0).length;

        return {
          course,
          chapters,
          totalQuestions,
          totalMastered,
          totalWrong,
          chaptersWithQuiz,
        };
      })
      .filter((entry) => {
        if (!kw) return true;
        return entry.course.title.toLowerCase().includes(kw) || entry.chapters.length > 0;
      });
  }, [isChapterScoped, courses, questions, keyword]);

  const allCatalogCollapsed =
    courseChapterCatalog.length > 0 &&
    courseChapterCatalog.every((entry) => collapsedCourseIds[entry.course.id]);

  const toggleAllCatalogCourses = () => {
    if (allCatalogCollapsed) {
      setCollapsedCourseIds({});
    } else {
      const next: Record<string, boolean> = {};
      for (const entry of courseChapterCatalog) {
        next[entry.course.id] = true;
      }
      setCollapsedCourseIds(next);
    }
  };

  const openChapterProblemTab = (
    courseId: string,
    chapterId: string,
    chapterNum: number
  ) => {
    openTab({
      id: `problems:chapter:${chapterId}`,
      kind: "problems",
      title: `Ch.${chapterNum} 题库`,
      courseId,
      chapterId,
    });
  };

  const openNewRoundModal = () => {
    setQuizReplaceRound(null);
    setQuizModalOpen(true);
  };

  const openRegenerateRoundModal = (roundNum: number) => {
    setQuizReplaceRound(roundNum);
    setQuizModalOpen(true);
  };

  return (
    <div className="h-full flex flex-col min-h-0 overflow-hidden">
      {/* Top Toolbar & Filters */}
      <div
        className={
          isChapterScoped
            ? "px-6 pt-5 pb-4 border-b shrink-0"
            : globalViewMode === "by-chapter"
            ? "px-6 pt-8 pb-2 shrink-0"
            : "px-6 pt-8 pb-4 border-b shrink-0"
        }
        style={{ background: "var(--org-bg)" }}
      >
        <div className={isChapterScoped ? "space-y-3" : "org-content-container space-y-4"}>
        <div
          className={
            isChapterScoped
              ? "flex flex-wrap items-center justify-between gap-3"
              : "flex flex-wrap items-center justify-between gap-3 border-b pb-4"
          }
        >
          <div className="flex items-center gap-3 min-w-0">
            {isChapterScoped && (
              <button
                type="button"
                onClick={() => openTab({ id: "problems", kind: "problems", title: "练习题库" })}
                title="返回题库主目录"
                className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] shrink-0"
                style={{ color: "var(--org-fg)" }}
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            {!isChapterScoped && (
              <ListChecks
                className="w-5 h-5 shrink-0"
                style={{ color: "var(--org-accent)" }}
              />
            )}
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h1
                className={
                  isChapterScoped
                    ? "text-xl font-semibold tracking-tight truncate"
                    : "text-lg font-semibold truncate"
                }
              >
                {isChapterScoped
                  ? `${scopedChapterNum ? `Ch.${scopedChapterNum} ` : ""}${scopedChapterTitle}`
                  : "练习题库"}
              </h1>
              {isChapterScoped && (
                <span
                  className="text-xs font-medium px-2.5 py-0.5 rounded-full shrink-0"
                  style={{ background: "var(--org-accent-soft)", color: "var(--org-accent)" }}
                >
                  本章题库
                </span>
              )}
              <span
                className="text-xs font-mono px-2.5 py-0.5 rounded-full font-medium shrink-0"
                style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
              >
                {isChapterScoped
                  ? `${filteredQuestions.length} / ${scopedQuestions.length}`
                  : questions.length}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1 relative shrink-0">
            {isChapterScoped && scopedChapterId && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    openTab({
                      id: `chapter:${scopedChapterId}`,
                      kind: "chapter",
                      title: scopedChapterNum
                        ? `${scopedChapterNum}. ${scopedChapterTitle}`
                        : scopedChapterTitle,
                      courseId:
                        chapterDetail?.course_id ?? scopedCourse?.id ?? scopedCourseId ?? "",
                      chapterId: scopedChapterId,
                    })
                  }
                  title="查看本章正文"
                  className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] shrink-0"
                  style={{ color: "var(--org-fg)" }}
                >
                  <FileText className="w-4 h-4" />
                </button>
                <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
              </>
            )}
            {/* Export Dropdown (only in chapter-scoped problem view; removed from global 练习题库 header) */}
            {isChapterScoped && (
              <>
                <div className="relative">
                  <button
                    ref={exportBtnRef}
                    type="button"
                    disabled={exporting || scopedQuestions.length === 0}
                    onClick={handleToggleExportMenu}
                    title="导出"
                    className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] disabled:opacity-50"
                    style={{ color: "var(--org-fg)" }}
                  >
                    {exporting ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Download className="w-4 h-4" />
                    )}
                  </button>

                  {exportMenuOpen && exportMenuPos && (
                    <div
                      ref={exportMenuRef}
                      className="fixed w-48 rounded-xl border shadow-xl p-1.5 z-[70] space-y-1 text-xs"
                      style={{
                        top: exportMenuPos.top,
                        left: exportMenuPos.left,
                        background: "var(--org-surface)",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          handleExport(resolveDefaultExportScope(), { format: "markdown" })
                        }
                        className="w-full text-left px-2.5 py-2 rounded-lg cursor-pointer font-medium hover:bg-[var(--org-hover)] flex items-center gap-2"
                      >
                        <Download className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--org-accent)" }} />
                        <span>导出 Markdown</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          handleExport(resolveDefaultExportScope(), { format: "pdf" })
                        }
                        className="w-full text-left px-2.5 py-2 rounded-lg cursor-pointer font-medium hover:bg-[var(--org-hover)] flex items-center gap-2"
                      >
                        <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--org-accent)" }} />
                        <span>导出 PDF</span>
                      </button>

                      <div
                        className="px-2 pt-1.5 pb-1 border-t space-y-1.5"
                        style={{ color: "var(--org-muted)" }}
                      >
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={exportIncludeAnswers}
                            onChange={(e) => setExportIncludeAnswers(e.target.checked)}
                          />
                          <span>包含解答</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={exportIncludeIdeas}
                            onChange={(e) => setExportIncludeIdeas(e.target.checked)}
                          />
                          <span>包含笔记</span>
                        </label>
                      </div>
                    </div>
                  )}
                </div>
                <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
              </>
            )}

            <button
              type="button"
              onClick={() => handleOpen("questions_root")}
              title="打开题库目录"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
              style={{ color: "var(--org-fg)" }}
            >
              <FolderOpen className="w-4 h-4" />
            </button>

            <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />

            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              title="刷新同步本地目录"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] disabled:opacity-50"
              style={{ color: "var(--org-fg)" }}
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>

            {isChapterScoped && targetRoundForRegen !== null && (
              <>
                <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
                <button
                  type="button"
                  disabled={!chapterDetail || chapterQuizJob?.status === "running"}
                  onClick={() => openRegenerateRoundModal(targetRoundForRegen)}
                  title={`重新生成第 ${targetRoundForRegen} 轮`}
                  className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] disabled:opacity-50"
                  style={{ color: "var(--org-fg)" }}
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
              </>
            )}

            {isChapterScoped && (
              <>
                <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
                <button
                  type="button"
                  disabled={!chapterDetail}
                  onClick={openNewRoundModal}
                  title={
                    chapterQuizJob?.status === "running"
                      ? `生成中 (${chapterQuizJob.doneCount}/${chapterQuizJob.totalCount})`
                      : "新生成一轮题目"
                  }
                  className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] disabled:opacity-50"
                  style={{ color: "var(--org-accent)" }}
                >
                  {chapterQuizJob?.status === "running" ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Multi-dimensional Filter Strip (or Search + Expand/Collapse in Course-Chapter view) */}
        {!isChapterScoped && globalViewMode === "by-chapter" ? (
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search
                className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: "var(--org-muted)" }}
              />
              <input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="筛选课程 / 章节 / 题目..."
                className="w-full pl-9 pr-3 py-1.5 rounded-lg border text-sm outline-none focus:border-[var(--org-accent)]"
                style={{ background: "var(--org-surface)" }}
              />
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setGlobalViewMode("by-chapter")}
                className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border cursor-pointer transition-colors"
                style={{
                  background: "var(--org-accent-soft)",
                  borderColor: "var(--org-accent)",
                  color: "var(--org-accent)",
                }}
              >
                <BookOpen className="w-3.5 h-3.5" />
                按课程章节
              </button>
              <button
                type="button"
                onClick={() => setGlobalViewMode("all")}
                className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border cursor-pointer transition-colors"
                style={{
                  background: "var(--org-surface)",
                  borderColor: "var(--org-border)",
                  color: "var(--org-muted)",
                }}
              >
                <LayoutList className="w-3.5 h-3.5" />
                全部题目
              </button>
              {courseChapterCatalog.length > 0 && (
                <button
                  type="button"
                  onClick={toggleAllCatalogCourses}
                  className="inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border cursor-pointer transition-colors hover:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
                >
                  {allCatalogCollapsed ? (
                    <ChevronRight className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                  <span>{allCatalogCollapsed ? "全部展开" : "全部折叠"}</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-xs">
          {!isChapterScoped && (
            <div className="flex items-center gap-1 mr-1">
              <button
                type="button"
                onClick={() => setGlobalViewMode("by-chapter")}
                className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border cursor-pointer transition-colors"
                style={{
                  background: "var(--org-surface)",
                  borderColor: "var(--org-border)",
                  color: "var(--org-muted)",
                }}
              >
                <BookOpen className="w-3.5 h-3.5" />
                按课程章节
              </button>
              <button
                type="button"
                onClick={() => setGlobalViewMode("all")}
                className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border cursor-pointer transition-colors"
                style={{
                  background: "var(--org-accent-soft)",
                  borderColor: "var(--org-accent)",
                  color: "var(--org-accent)",
                }}
              >
                <LayoutList className="w-3.5 h-3.5" />
                全部题目
              </button>
            </div>
          )}
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: "var(--org-muted)" }}
            />
            <input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索标题 / 知识点..."
              className="pl-8 pr-3 py-1.5 w-44 rounded-lg border text-xs outline-none focus:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface)" }}
            />
          </div>

          {!isChapterScoped && (
            <>
              <select
                value={courseFilter}
                onChange={(e) => {
                  setCourseFilter(e.target.value);
                  setChapterFilter("__all__");
                  setRoundFilter("__all__");
                }}
                className="px-2.5 py-1.5 rounded-lg border outline-none cursor-pointer"
                style={{ background: "var(--org-surface)" }}
              >
                <option value="__all__">全部课程</option>
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>

              <select
                value={chapterFilter}
                onChange={(e) => {
                  setChapterFilter(e.target.value);
                  setRoundFilter("__all__");
                }}
                className="px-2.5 py-1.5 rounded-lg border outline-none cursor-pointer max-w-[180px]"
                style={{ background: "var(--org-surface)" }}
              >
                <option value="__all__">全部章节</option>
                {availableChapters.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    Ch.{ch.num} · {ch.title}
                  </option>
                ))}
              </select>
            </>
          )}

          {/* Inline Rounds Dropdown (全部 + divider + 第1轮, 第2轮...) */}
          <div ref={toolbarMenuRef} className="flex flex-wrap items-center gap-2">
            {(isChapterScoped ? chapterRoundCounts.length > 0 : availableRounds.length > 0) && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu((m) => (m === "round" ? null : "round"));
                    setFilterSubmenu(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border cursor-pointer transition-colors"
                  style={{
                    background:
                      roundFilter !== "__all__" ? "var(--org-accent-soft)" : "var(--org-surface)",
                    borderColor:
                      roundFilter !== "__all__" ? "var(--org-accent)" : "var(--org-border)",
                    color: roundFilter !== "__all__" ? "var(--org-accent)" : "var(--org-fg)",
                  }}
                >
                  <span>
                    {roundFilter === "__all__" ? "轮次" : `第 ${roundFilter} 轮`}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 opacity-70" />
                </button>
                {openMenu === "round" && (
                  <div
                    className="absolute left-0 top-full mt-1.5 min-w-[144px] rounded-xl border shadow-xl p-1 z-40 text-xs"
                    style={{ background: "var(--org-surface)", borderColor: "var(--org-border)" }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setRoundFilter("__all__");
                        setOpenMenu(null);
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                      style={{
                        color:
                          roundFilter === "__all__" ? "var(--org-accent)" : "var(--org-fg)",
                        fontWeight: roundFilter === "__all__" ? 600 : 400,
                      }}
                    >
                      <span>
                        全部{isChapterScoped ? ` (${scopedQuestions.length})` : ""}
                      </span>
                      {roundFilter === "__all__" && <Check className="w-3.5 h-3.5" />}
                    </button>
                    <div
                      className="my-1 border-t"
                      style={{ borderColor: "var(--org-border)" }}
                    />
                    {(isChapterScoped
                      ? chapterRoundCounts
                      : availableRounds.map((rn) => ({ round: rn, count: null as number | null }))
                    ).map(({ round, count }) => {
                      const active = roundFilter === String(round);
                      return (
                        <button
                          key={round}
                          type="button"
                          onClick={() => {
                            setRoundFilter(String(round));
                            setOpenMenu(null);
                          }}
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                          style={{
                            color: active ? "var(--org-accent)" : "var(--org-fg)",
                            fontWeight: active ? 600 : 400,
                          }}
                        >
                          <span>
                            第 {round} 轮{count !== null ? ` (${count})` : ""}
                          </span>
                          {active && <Check className="w-3.5 h-3.5" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Cascading Filter Dropdown: 筛选 -> (题型 | 难度 | 状态) -> right submenu */}
            {(() => {
              const activeFilterCount =
                (typeFilter !== "__all__" ? 1 : 0) +
                (diffFilter !== "__all__" ? 1 : 0) +
                (statusFilter !== "__all__" ? 1 : 0);
              return (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu((m) => {
                        const next = m === "filter" ? null : "filter";
                        if (!next) setFilterSubmenu(null);
                        return next;
                      });
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border cursor-pointer transition-colors"
                    style={{
                      background:
                        activeFilterCount > 0 ? "var(--org-accent-soft)" : "var(--org-surface)",
                      borderColor:
                        activeFilterCount > 0 ? "var(--org-accent)" : "var(--org-border)",
                      color: activeFilterCount > 0 ? "var(--org-accent)" : "var(--org-fg)",
                    }}
                  >
                    <Filter className="w-3.5 h-3.5 opacity-75" />
                    <span>筛选{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}</span>
                    <ChevronDown className="w-3.5 h-3.5 opacity-70" />
                  </button>

                  {openMenu === "filter" && (
                    <div
                      className="absolute left-0 top-full mt-1.5 min-w-[132px] rounded-xl border shadow-xl p-1 z-40 text-xs"
                      style={{
                        background: "var(--org-surface)",
                        borderColor: "var(--org-border)",
                      }}
                    >
                      {(
                        [
                          {
                            id: "type" as const,
                            label: "题型",
                            activeVal:
                              typeFilter !== "__all__"
                                ? TYPE_LABELS[typeFilter as QuestionType] ?? typeFilter
                                : null,
                          },
                          {
                            id: "difficulty" as const,
                            label: "难度",
                            activeVal:
                              diffFilter !== "__all__"
                                ? DIFF_LABELS[diffFilter as QuestionDifficulty] ?? diffFilter
                                : null,
                          },
                          {
                            id: "status" as const,
                            label: "状态",
                            activeVal:
                              statusFilter !== "__all__"
                                ? STATUS_LABELS[statusFilter as "todo" | "mastered" | "wrong"]
                                : null,
                          },
                        ]
                      ).map((cat) => {
                        const isOpenSub = filterSubmenu === cat.id;
                        return (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() =>
                              setFilterSubmenu((cur) => (cur === cat.id ? null : cat.id))
                            }
                            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                            style={{
                              background: isOpenSub ? "var(--org-hover)" : "transparent",
                              color: cat.activeVal ? "var(--org-accent)" : "var(--org-fg)",
                              fontWeight: cat.activeVal ? 600 : 400,
                            }}
                          >
                            <span>{cat.label}</span>
                            <span className="inline-flex items-center gap-1">
                              {cat.activeVal && (
                                <span className="text-[10px] opacity-85">{cat.activeVal}</span>
                              )}
                              <ChevronRight className="w-3.5 h-3.5 opacity-60" />
                            </span>
                          </button>
                        );
                      })}

                      {activeFilterCount > 0 && (
                        <>
                          <div
                            className="my-1 border-t"
                            style={{ borderColor: "var(--org-border)" }}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setTypeFilter("__all__");
                              setDiffFilter("__all__");
                              setStatusFilter("__all__");
                              setFilterSubmenu(null);
                              setOpenMenu(null);
                            }}
                            className="w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                            style={{ color: "var(--org-muted)" }}
                          >
                            重置筛选
                          </button>
                        </>
                      )}

                      {/* Second-level submenu positioned to the right */}
                      {filterSubmenu && (
                        <div
                          className="absolute left-full top-0 ml-1.5 min-w-[136px] max-h-[280px] overflow-y-auto rounded-xl border shadow-xl p-1 z-50 text-xs"
                          style={{
                            background: "var(--org-surface)",
                            borderColor: "var(--org-border)",
                          }}
                        >
                          {filterSubmenu === "type" && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setTypeFilter("__all__");
                                  setFilterSubmenu(null);
                                  setOpenMenu(null);
                                }}
                                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                                style={{
                                  color:
                                    typeFilter === "__all__"
                                      ? "var(--org-accent)"
                                      : "var(--org-fg)",
                                  fontWeight: typeFilter === "__all__" ? 600 : 400,
                                }}
                              >
                                <span>不限</span>
                                {typeFilter === "__all__" && <Check className="w-3.5 h-3.5" />}
                              </button>
                              <div
                                className="my-1 border-t"
                                style={{ borderColor: "var(--org-border)" }}
                              />
                              {ACTIVE_QUESTION_TYPES.map((k) => {
                                const active = typeFilter === k;
                                return (
                                  <button
                                    key={k}
                                    type="button"
                                    onClick={() => {
                                      setTypeFilter(k);
                                      setFilterSubmenu(null);
                                      setOpenMenu(null);
                                    }}
                                    className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                                    style={{
                                      color: active ? "var(--org-accent)" : "var(--org-fg)",
                                      fontWeight: active ? 600 : 400,
                                    }}
                                  >
                                    <span>{TYPE_LABELS[k]}</span>
                                    {active && <Check className="w-3.5 h-3.5" />}
                                  </button>
                                );
                              })}
                            </>
                          )}

                          {filterSubmenu === "difficulty" && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setDiffFilter("__all__");
                                  setFilterSubmenu(null);
                                  setOpenMenu(null);
                                }}
                                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                                style={{
                                  color:
                                    diffFilter === "__all__"
                                      ? "var(--org-accent)"
                                      : "var(--org-fg)",
                                  fontWeight: diffFilter === "__all__" ? 600 : 400,
                                }}
                              >
                                <span>不限</span>
                                {diffFilter === "__all__" && <Check className="w-3.5 h-3.5" />}
                              </button>
                              <div
                                className="my-1 border-t"
                                style={{ borderColor: "var(--org-border)" }}
                              />
                              {(Object.keys(DIFF_LABELS) as QuestionDifficulty[]).map((k) => {
                                const active = diffFilter === k;
                                return (
                                  <button
                                    key={k}
                                    type="button"
                                    onClick={() => {
                                      setDiffFilter(k);
                                      setFilterSubmenu(null);
                                      setOpenMenu(null);
                                    }}
                                    className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                                    style={{
                                      color: active ? "var(--org-accent)" : "var(--org-fg)",
                                      fontWeight: active ? 600 : 400,
                                    }}
                                  >
                                    <span>{DIFF_LABELS[k]}</span>
                                    {active && <Check className="w-3.5 h-3.5" />}
                                  </button>
                                );
                              })}
                            </>
                          )}

                          {filterSubmenu === "status" && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setStatusFilter("__all__");
                                  setFilterSubmenu(null);
                                  setOpenMenu(null);
                                }}
                                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                                style={{
                                  color:
                                    statusFilter === "__all__"
                                      ? "var(--org-accent)"
                                      : "var(--org-fg)",
                                  fontWeight: statusFilter === "__all__" ? 600 : 400,
                                }}
                              >
                                <span>不限</span>
                                {statusFilter === "__all__" && <Check className="w-3.5 h-3.5" />}
                              </button>
                              <div
                                className="my-1 border-t"
                                style={{ borderColor: "var(--org-border)" }}
                              />
                              {(["todo", "wrong", "mastered"] as const).map((k) => {
                                const active = statusFilter === k;
                                return (
                                  <button
                                    key={k}
                                    type="button"
                                    onClick={() => {
                                      setStatusFilter(k);
                                      setFilterSubmenu(null);
                                      setOpenMenu(null);
                                    }}
                                    className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                                    style={{
                                      color: active ? "var(--org-accent)" : "var(--org-fg)",
                                      fontWeight: active ? 600 : 400,
                                    }}
                                  >
                                    <span>{STATUS_LABELS[k]}</span>
                                    {active && <Check className="w-3.5 h-3.5" />}
                                  </button>
                                );
                              })}
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Sort Dropdown: 默认 | 按难度 | 按题型 | 按完成度 */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setOpenMenu((m) => (m === "sort" ? null : "sort"));
                  setFilterSubmenu(null);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border cursor-pointer transition-colors"
                style={{
                  background:
                    sortBy !== "default" ? "var(--org-accent-soft)" : "var(--org-surface)",
                  borderColor:
                    sortBy !== "default" ? "var(--org-accent)" : "var(--org-border)",
                  color: sortBy !== "default" ? "var(--org-accent)" : "var(--org-fg)",
                }}
              >
                <ArrowUpDown className="w-3.5 h-3.5 opacity-75" />
                <span>
                  {sortBy === "default"
                    ? "排序"
                    : sortBy === "difficulty"
                    ? "按难度"
                    : sortBy === "type"
                    ? "按题型"
                    : "按完成度"}
                </span>
                <ChevronDown className="w-3.5 h-3.5 opacity-70" />
              </button>
              {openMenu === "sort" && (
                <div
                  className="absolute left-0 top-full mt-1.5 min-w-[144px] rounded-xl border shadow-xl p-1 z-40 text-xs"
                  style={{ background: "var(--org-surface)", borderColor: "var(--org-border)" }}
                >
                  {(
                    [
                      { id: "default" as const, label: "默认排序" },
                      { id: "difficulty" as const, label: "按难度排序" },
                      { id: "type" as const, label: "按题型排序" },
                      { id: "status" as const, label: "按完成度（未做/错题/掌握）" },
                    ]
                  ).map((opt) => {
                    const active = sortBy === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setSortBy(opt.id);
                          setOpenMenu(null);
                        }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)] text-left"
                        style={{
                          color: active ? "var(--org-accent)" : "var(--org-fg)",
                          fontWeight: active ? 600 : 400,
                        }}
                      >
                        <span className="whitespace-nowrap">{opt.label}</span>
                        {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setFlaggedOnly((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border cursor-pointer"
            style={{
              background: flaggedOnly ? "var(--org-accent-soft)" : "var(--org-surface)",
              borderColor: flaggedOnly ? "var(--org-accent)" : "var(--org-border)",
              color: flaggedOnly ? "var(--org-accent)" : "var(--org-muted)",
            }}
          >
            <Bookmark className="w-3.5 h-3.5" />
            仅看标记
          </button>
        </div>
        )}

        {notice && (
          <div
            className="text-xs px-3 py-2 rounded-lg border"
            style={{
              background: "var(--org-accent-soft)",
              borderColor: "var(--org-accent-ring)",
              color: "var(--org-accent)",
            }}
          >
            {notice}
          </div>
        )}
        {error && (
          <div className="text-xs px-3 py-2 rounded-lg border border-red-300 text-red-600 bg-red-50/60">
            {error}
          </div>
        )}
        </div>
      </div>

      {/* Global Course -> Chapter Expandable Tree Catalog */}
      {!isChapterScoped && globalViewMode === "by-chapter" ? (
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5">
          <div className="org-content-container space-y-3 pb-16">
            {courseChapterCatalog.length === 0 ? (
              <div
                className="rounded-2xl border border-dashed px-6 py-12 text-center space-y-2"
                style={{ background: "var(--org-surface)" }}
              >
                <div className="text-sm font-semibold">暂无可浏览的课程章节</div>
                <p className="text-xs leading-relaxed" style={{ color: "var(--org-muted)" }}>
                  创建课程并规划章节后，可在此按课程与章节进入对应题库。
                </p>
              </div>
            ) : (
              courseChapterCatalog.map((entry) => {
                const collapsed = Boolean(collapsedCourseIds[entry.course.id]);
                return (
                  <div
                    key={entry.course.id}
                    className="rounded-2xl border overflow-hidden"
                    style={{ background: "var(--org-surface)" }}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setCollapsedCourseIds((prev) => ({
                          ...prev,
                          [entry.course.id]: !prev[entry.course.id],
                        }))
                      }
                      className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                      style={{
                        background: collapsed ? "var(--org-surface)" : "var(--org-bg)",
                      }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
                          style={{ color: "var(--org-muted)" }}
                        >
                          {collapsed ? (
                            <ChevronRight className="w-4 h-4" />
                          ) : (
                            <ChevronDown className="w-4 h-4" />
                          )}
                        </span>
                        <BookOpen
                          className="w-4 h-4 shrink-0"
                          style={{ color: "var(--org-accent)" }}
                        />
                        <span className="text-sm font-semibold truncate">
                          {entry.course.title}
                        </span>
                        <span
                          className="text-[11px] font-mono px-2 py-0.5 rounded-full shrink-0"
                          style={{
                            background: "var(--org-surface-subtle)",
                            color: "var(--org-muted)",
                          }}
                        >
                          {entry.chapters.length} 章 · {entry.totalQuestions} 题
                        </span>
                      </div>

                      <div
                        className="flex items-center gap-2 text-[11px] shrink-0"
                        style={{ color: "var(--org-muted)" }}
                      >
                        {entry.totalMastered > 0 && (
                          <span style={{ color: "var(--org-accent)" }}>
                            掌握 {entry.totalMastered}
                          </span>
                        )}
                        {entry.totalWrong > 0 && (
                          <span className="text-red-500">错题 {entry.totalWrong}</span>
                        )}
                      </div>
                    </button>

                    {!collapsed && (
                      <div className="divide-y border-t">
                        {entry.chapters.length === 0 ? (
                          <div
                            className="px-5 py-4 text-xs"
                            style={{ color: "var(--org-muted)" }}
                          >
                            该课程尚未规划章节。
                          </div>
                        ) : (
                          entry.chapters.map((ch) => (
                            <div
                              key={ch.id}
                              onClick={() =>
                                openChapterProblemTab(
                                  entry.course.id,
                                  ch.id,
                                  ch.chapter_number
                                )
                              }
                              className="group px-5 py-3 flex items-center justify-between gap-3 cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <span
                                  className="font-mono text-xs px-2 py-0.5 rounded-md shrink-0"
                                  style={{
                                    background:
                                      ch.total > 0
                                        ? "var(--org-accent-soft)"
                                        : "var(--org-surface-subtle)",
                                    color:
                                      ch.total > 0
                                        ? "var(--org-accent)"
                                        : "var(--org-muted)",
                                  }}
                                >
                                  Ch.{ch.chapter_number}
                                </span>
                                <div className="min-w-0">
                                  <div className="text-sm font-medium truncate group-hover:text-[var(--org-accent)] transition-colors">
                                    {ch.title}
                                  </div>
                                  <div
                                    className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px]"
                                    style={{ color: "var(--org-muted)" }}
                                  >
                                    {ch.rounds.length > 0 ? (
                                      ch.rounds.map((r) => (
                                        <span
                                          key={r.round}
                                          className="px-1.5 py-0.5 rounded font-mono"
                                          style={{ background: "var(--org-surface-subtle)" }}
                                        >
                                          第 {r.round} 轮 · {r.count} 题
                                        </span>
                                      ))
                                    ) : (
                                      <span>暂未生成习题</span>
                                    )}
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-2.5 shrink-0">
                                {ch.total > 0 && (
                                  <div
                                    className="hidden sm:flex items-center gap-2 text-[11px] font-mono"
                                    style={{ color: "var(--org-muted)" }}
                                  >
                                    <span>共 {ch.total} 题</span>
                                    {ch.mastered > 0 && (
                                      <span style={{ color: "var(--org-accent)" }}>
                                        ✓{ch.mastered}
                                      </span>
                                    )}
                                    {ch.wrong > 0 && (
                                      <span className="text-red-500">✕{ch.wrong}</span>
                                    )}
                                  </div>
                                )}
                                <span
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors"
                                  style={{
                                    background:
                                      ch.total > 0
                                        ? "var(--org-accent-soft)"
                                        : "var(--org-surface-subtle)",
                                    color:
                                      ch.total > 0
                                        ? "var(--org-accent)"
                                        : "var(--org-muted)",
                                  }}
                                >
                                  <span>{ch.total > 0 ? "进入题库" : "去生成"}</span>
                                  <ArrowRight className="w-3.5 h-3.5" />
                                </span>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : filteredQuestions.length === 0 ? (
        <div className="flex-1 flex items-center justify-center p-8">
          <div
            className="rounded-2xl border border-dashed p-10 text-center max-w-md space-y-3"
            style={{ background: "var(--org-surface-subtle)" }}
          >
            {scopedQuestions.length > 0 ? (
              <>
                <div className="text-sm font-semibold">当前筛选条件下暂无匹配题目</div>
                <p className="text-xs leading-relaxed" style={{ color: "var(--org-muted)" }}>
                  当前范围内共有 {scopedQuestions.length} 道练习题，但没有符合当前筛选条件的题目。
                </p>
                <button
                  type="button"
                  onClick={() => {
                    if (!isChapterScoped) {
                      setCourseFilter("__all__");
                      setChapterFilter("__all__");
                    }
                    setRoundFilter("__all__");
                    setDiffFilter("__all__");
                    setTypeFilter("__all__");
                    setStatusFilter("__all__");
                    setFlaggedOnly(false);
                    setKeyword("");
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium cursor-pointer"
                  style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                >
                  清除筛选
                </button>
              </>
            ) : (
              <>
                <div className="text-sm font-semibold">
                  {isChapterScoped ? "本章暂无练习题" : "暂无练习题"}
                </div>
                <p className="text-xs leading-relaxed" style={{ color: "var(--org-muted)" }}>
                  {isChapterScoped
                    ? "点击下方按钮即可为本章节新生成一轮精选习题。"
                    : "请打开任意课程章节，或切换到「按课程章节」视图进入对应章节生成习题。"}
                </p>
                {isChapterScoped && chapterDetail && (
                  <button
                    type="button"
                    onClick={openNewRoundModal}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium cursor-pointer"
                    style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    新生成一轮题目
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        <div ref={workspaceRowRef} className="flex-1 min-h-0 flex overflow-hidden">
          {/* LEFT MASTER LIST: Resizable (220px–520px) + Collapsible + Selection Toolbar + 1-line rows */}
          <div
            ref={masterListRef}
            style={{
              width: listCollapsed ? 40 : listWidth,
              minWidth: listCollapsed ? 40 : 220,
              maxWidth: listCollapsed ? 40 : 520,
              background: "var(--org-bg)",
            }}
            className="shrink-0 flex flex-col min-h-0 overflow-hidden transition-[width,min-width] duration-200 ease-out"
          >
            {listCollapsed ? (
              <div
                className="h-full flex flex-col items-center py-2 border-r"
                style={{ background: "var(--org-surface-subtle)", borderColor: "var(--org-border)" }}
              >
                <button
                  type="button"
                  onClick={toggleListCollapsed}
                  title="展开题目列表"
                  className="org-icon-btn w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer"
                  style={{ color: "var(--org-fg)" }}
                >
                  <PanelLeftOpen className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <>
            {/* Smart Select-All / Deselect-All & Batch Action Strip */}
            <div
              className="h-10 px-3 border-b flex items-center justify-between gap-2 text-xs shrink-0 select-none overflow-hidden"
              style={{ background: "var(--org-surface-subtle)" }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={handleToggleSelectAllOrNone}
                  title={hasAnySelected ? "全不选" : "全选"}
                  className="inline-flex items-center gap-1.5 px-1 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors hover:bg-[var(--org-hover)] whitespace-nowrap shrink-0"
                  style={{
                    color: hasAnySelected ? "var(--org-accent)" : "var(--org-fg)",
                  }}
                >
                  {hasAnySelected ? (
                    <CheckSquare className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Square className="w-3.5 h-3.5 shrink-0" />
                  )}
                  {showSelectAllLabel && (
                    <span className="whitespace-nowrap">
                      {hasAnySelected ? "全不选" : "全选"}
                    </span>
                  )}
                </button>

                {hasAnySelected && showSelectAllLabel && (
                  <span
                    className="font-mono text-[11px] whitespace-nowrap shrink-0"
                    style={{ color: "var(--org-accent)" }}
                  >
                    已选 {selectedIds.size}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {hasAnySelected && (
                  <>
                    <button
                      type="button"
                      disabled={exporting}
                      onClick={() => handleExport("selected")}
                      title={`导出已勾选的 ${selectedIds.size} 道题目`}
                      className="w-6 h-6 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] disabled:opacity-50"
                      style={{ color: "var(--org-fg)" }}
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                    <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
                    <button
                      type="button"
                      onClick={handleDeleteSelected}
                      title={`删除已勾选的 ${selectedIds.size} 道题目`}
                      className="w-6 h-6 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                      style={{ color: "var(--org-fg)" }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                    <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
                  </>
                )}
                <button
                  type="button"
                  onClick={toggleListCollapsed}
                  title="收起题目列表"
                  className="w-6 h-6 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                  style={{ color: "var(--org-muted)" }}
                >
                  <PanelLeftClose className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto divide-y">
              {filteredQuestions.map((q) => {
                const active = q.id === selectedQuestion?.id;
                const checked = selectedIds.has(q.id);
                return (
                  <div
                    key={q.id}
                    onClick={() => setSelectedQuestionId(q.id)}
                    className="group flex items-center gap-2 px-3 py-2.5 text-xs cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                    style={{
                      background: active ? "var(--org-accent-soft)" : undefined,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => handleToggleOneSelect(q.id)}
                      onClick={(e) => e.stopPropagation()}
                      aria-label={`选择题目 ${q.title}`}
                      className="w-3.5 h-3.5 rounded cursor-pointer shrink-0 accent-[var(--org-accent)]"
                    />

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        updateQuestion(q.id, { flagged: !q.flagged }).catch(() => {});
                      }}
                      title={q.flagged ? "取消标记" : "标记题目"}
                      className="shrink-0 cursor-pointer"
                      style={{
                        color: q.flagged ? "var(--org-accent)" : "var(--org-border-strong)",
                      }}
                    >
                      <Bookmark
                        className="w-3.5 h-3.5"
                        fill={q.flagged ? "currentColor" : "none"}
                      />
                    </button>

                    <span
                      className="font-mono text-[10px] px-1.5 py-0.5 rounded shrink-0"
                      style={{
                        background: "var(--org-surface)",
                        color: "var(--org-muted)",
                      }}
                      title={`第 ${q.chapter_number} 章 · 第 ${q.round_number} 轮`}
                    >
                      {isChapterScoped ? `R${q.round_number}` : `C${q.chapter_number}·R${q.round_number}`}
                    </span>

                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded shrink-0 font-medium"
                      style={{
                        background: "var(--org-surface-subtle)",
                        color: "var(--org-accent)",
                      }}
                    >
                      {TYPE_LABELS[q.question_type] ?? q.question_type}
                    </span>

                    <span
                      className="flex-1 min-w-0 truncate font-medium"
                      style={{ color: active ? "var(--org-accent)" : "var(--org-fg)" }}
                      title={q.title}
                    >
                      {q.title}
                    </span>

                    <span
                      className="font-mono text-[10px] uppercase shrink-0"
                      style={{ color: "var(--org-muted)" }}
                    >
                      {q.difficulty}
                    </span>

                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      title={STATUS_LABELS[q.status]}
                      style={{
                        backgroundColor:
                          q.status === "mastered"
                            ? "var(--org-accent)"
                            : q.status === "wrong"
                            ? "#DC2626"
                            : "var(--org-border-strong)",
                      }}
                    />

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteOne(q);
                      }}
                      title="删除此题"
                      className="opacity-0 group-hover:opacity-80 hover:!opacity-100 hover:text-red-500 p-0.5 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
              </>
            )}
          </div>

          {/* Drag Resize Handle between Question List and Detail Workspace */}
          {!listCollapsed && (
          <div
            onPointerDown={startResizeMasterList}
            title="拖动调整题目列表宽度"
            className="relative w-0 shrink-0 z-20 select-none"
          >
            <div className="group absolute inset-y-0 -left-1.5 w-3 cursor-col-resize flex justify-center touch-none">
              <div className="h-full w-px" style={{ background: "var(--org-border)" }} />
              <div
                className="pointer-events-none absolute inset-y-0 w-[3px] opacity-0 group-hover:opacity-75 transition-opacity"
                style={{ background: "var(--org-accent)" }}
              />
            </div>
          </div>
          )}

          {/* RIGHT DETAIL WORKSPACE (Stem Column + Optional Composable Side Column) */}
          <div
            ref={detailContainerRef}
            className="relative flex-1 min-w-0 flex overflow-hidden"
          >
            {/* Stem & Inline Panels Column */}
            <div ref={detailScrollRef} className="flex-1 min-w-0 overflow-y-auto px-6 py-5">
              {selectedQuestion && (
                <div className="max-w-3xl mx-auto space-y-5 pb-16">
                  {/* Metadata Header (badges & actions on top row, full-width title below so narrow panes never squish title) */}
                  <div className="border-b pb-4 space-y-3">
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] min-w-0">
                          <span
                            className="px-2 py-0.5 rounded-full font-medium"
                            style={{
                              background: "var(--org-accent-soft)",
                              color: "var(--org-accent)",
                            }}
                          >
                            {selectedQuestion.course_title || selectedQuestion.course_id} · Ch.
                            {selectedQuestion.chapter_number}
                          </span>
                          <span
                            className="px-2 py-0.5 rounded-full font-mono font-medium"
                            style={{
                              background: "var(--org-surface-subtle)",
                              color: "var(--org-fg)",
                            }}
                          >
                            第 {selectedQuestion.round_number} 轮
                          </span>
                          <span
                            className="px-2 py-0.5 rounded-full font-medium"
                            style={{
                              background: "var(--org-surface-subtle)",
                              color: "var(--org-accent)",
                            }}
                          >
                            {TYPE_LABELS[selectedQuestion.question_type] ??
                              selectedQuestion.question_type}
                          </span>
                          <span
                            className="px-2 py-0.5 rounded-full font-mono"
                            style={{
                              background: "var(--org-surface-subtle)",
                              color: "var(--org-muted)",
                            }}
                          >
                            {DIFF_LABELS[selectedQuestion.difficulty] ??
                              selectedQuestion.difficulty}
                          </span>
                          {sourceMode && SOURCE_LABELS[sourceMode] && (
                            <span
                              className="px-2 py-0.5 rounded-full"
                              style={{
                                background: "var(--org-surface-subtle)",
                                color: "var(--org-muted)",
                              }}
                            >
                              {SOURCE_LABELS[sourceMode]}
                            </span>
                          )}
                          {selectedQuestion.review?.verified === true ? (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full"
                              style={{
                                background: "var(--org-surface-subtle)",
                                color: "var(--org-accent)",
                              }}
                              title={String(selectedQuestion.review?.notes ?? "已通过审校")}
                            >
                              <ShieldCheck className="w-3 h-3" />
                              核验通过
                            </span>
                          ) : (
                            <span
                              className="px-2 py-0.5 rounded-full"
                              style={{ color: "var(--org-muted)" }}
                              title={String(selectedQuestion.review?.notes || "尚未通过核验")}
                            >
                              待复核
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              editingQuestion
                                ? (setEditingQuestion(false), setEditDraft(null))
                                : handleStartEditQuestion()
                            }
                            title="编辑"
                            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                            style={{
                              background: editingQuestion ? "var(--org-accent-soft)" : undefined,
                              color: editingQuestion ? "var(--org-accent)" : "var(--org-fg)",
                            }}
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
                          <button
                            type="button"
                            onClick={() =>
                              handleExport("single", { question_id: selectedQuestion.id })
                            }
                            title="导出"
                            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                            style={{ color: "var(--org-fg)" }}
                          >
                            <Download className="w-4 h-4" />
                          </button>
                          <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
                          <button
                            type="button"
                            onClick={() =>
                              updateQuestion(selectedQuestion.id, {
                                flagged: !selectedQuestion.flagged,
                              })
                            }
                            title={selectedQuestion.flagged ? "取消标记" : "标记"}
                            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                            style={{
                              color: selectedQuestion.flagged
                                ? "var(--org-accent)"
                                : "var(--org-fg)",
                            }}
                          >
                            <Bookmark
                              className="w-4 h-4"
                              fill={selectedQuestion.flagged ? "currentColor" : "none"}
                            />
                          </button>
                          <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
                          <button
                            type="button"
                            onClick={() => handleOpen("question", selectedQuestion.id)}
                            title="打开目录"
                            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                            style={{ color: "var(--org-fg)" }}
                          >
                            <FolderOpen className="w-4 h-4" />
                          </button>
                          <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
                          <button
                            type="button"
                            onClick={() => handleDeleteOne(selectedQuestion)}
                            title="删除"
                            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                            style={{ color: "var(--org-fg)" }}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                          <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
                          <button
                            type="button"
                            onClick={() => {
                              setRegenOpen((v) => !v);
                              setEditingQuestion(false);
                            }}
                            disabled={regeneratingId === selectedQuestion.id}
                            title="重新生成"
                            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] disabled:opacity-50"
                            style={{
                              background: regenOpen ? "var(--org-accent-soft)" : undefined,
                              color: "var(--org-accent)",
                            }}
                          >
                            {regeneratingId === selectedQuestion.id ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Sparkles className="w-4 h-4" />
                            )}
                          </button>
                        </div>
                      </div>

                      <h2 className="w-full text-lg font-semibold tracking-tight leading-snug break-words">
                        {selectedQuestion.title}
                      </h2>
                    </div>

                    {/* Inline Single-Question Regeneration Panel */}
                    {regenOpen && (
                      <div
                        className="rounded-xl border p-3.5 space-y-2.5 text-xs"
                        style={{ background: "var(--org-surface-subtle)" }}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold flex items-center gap-1.5">
                            <Sparkles className="w-3.5 h-3.5" style={{ color: "var(--org-accent)" }} />
                            单题重新生成并审校
                          </span>
                          <button
                            type="button"
                            onClick={() => setRegenOpen(false)}
                            className="cursor-pointer opacity-60 hover:opacity-100"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            value={regenDifficulty}
                            onChange={(e) =>
                              setRegenDifficulty(e.target.value as QuestionDifficulty)
                            }
                            className="px-2.5 py-1.5 rounded-lg border outline-none cursor-pointer"
                            style={{ background: "var(--org-surface)" }}
                          >
                            {(Object.keys(DIFF_LABELS) as QuestionDifficulty[]).map((k) => (
                              <option key={k} value={k}>
                                难度：{DIFF_LABELS[k]}
                              </option>
                            ))}
                          </select>
                          <select
                            value={regenType}
                            onChange={(e) => setRegenType(e.target.value as QuestionType)}
                            className="px-2.5 py-1.5 rounded-lg border outline-none cursor-pointer"
                            style={{ background: "var(--org-surface)" }}
                          >
                            {ACTIVE_QUESTION_TYPES.map((k) => (
                              <option key={k} value={k}>
                                题型：{TYPE_LABELS[k]}
                              </option>
                            ))}
                          </select>
                          <input
                            value={regenInstruction}
                            onChange={(e) => setRegenInstruction(e.target.value)}
                            placeholder="输入调整要求..."
                            className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border outline-none focus:border-[var(--org-accent)]"
                            style={{ background: "var(--org-surface)" }}
                          />
                          {regeneratingId === selectedQuestion.id ? (
                            <button
                              type="button"
                              onClick={() => regenAbortRef.current?.abort()}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border font-medium cursor-pointer transition-opacity hover:opacity-85"
                              style={{
                                background: "var(--org-accent-soft)",
                                borderColor: "var(--org-accent-ring)",
                                color: "var(--org-accent)",
                              }}
                            >
                              <Square className="w-3.5 h-3.5 fill-current" />
                              取消生成
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={handleRegenerateCurrent}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-medium cursor-pointer"
                              style={{
                                background: "var(--org-accent)",
                                color: "var(--org-accent-fg)",
                              }}
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              重新生成
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Inline Question Editor */}
                    {editingQuestion && editDraft && (
                      <div
                        className="rounded-xl border p-4 space-y-3 text-xs"
                        style={{ background: "var(--org-surface-subtle)" }}
                      >
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                          <label className="space-y-1 md:col-span-1">
                            <span style={{ color: "var(--org-muted)" }}>题目标题</span>
                            <input
                              value={editDraft.title}
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, title: e.target.value })
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border outline-none focus:border-[var(--org-accent)]"
                              style={{ background: "var(--org-surface)" }}
                            />
                          </label>
                          <label className="space-y-1">
                            <span style={{ color: "var(--org-muted)" }}>难度</span>
                            <select
                              value={editDraft.difficulty}
                              onChange={(e) =>
                                setEditDraft({
                                  ...editDraft,
                                  difficulty: e.target.value as QuestionDifficulty,
                                })
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border outline-none cursor-pointer"
                              style={{ background: "var(--org-surface)" }}
                            >
                              {(Object.keys(DIFF_LABELS) as QuestionDifficulty[]).map((k) => (
                                <option key={k} value={k}>
                                  {DIFF_LABELS[k]}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="space-y-1">
                            <span style={{ color: "var(--org-muted)" }}>题型</span>
                            <select
                              value={editDraft.question_type}
                              onChange={(e) =>
                                setEditDraft({
                                  ...editDraft,
                                  question_type: e.target.value as QuestionType,
                                })
                              }
                              className="w-full px-2.5 py-1.5 rounded-lg border outline-none cursor-pointer"
                              style={{ background: "var(--org-surface)" }}
                            >
                              {ACTIVE_QUESTION_TYPES.map((k) => (
                                <option key={k} value={k}>
                                  {TYPE_LABELS[k]}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>

                        <label className="block space-y-1">
                          <span style={{ color: "var(--org-muted)" }}>题干 Markdown</span>
                          <textarea
                            rows={6}
                            value={editDraft.stem_md}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, stem_md: e.target.value })
                            }
                            className="w-full px-3 py-2 rounded-lg border font-mono text-xs outline-none focus:border-[var(--org-accent)] resize-y"
                            style={{ background: "var(--org-surface)" }}
                          />
                        </label>

                        <label className="block space-y-1">
                          <span style={{ color: "var(--org-muted)" }}>参考答案与解析 Markdown</span>
                          <textarea
                            rows={6}
                            value={editDraft.answer_md}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, answer_md: e.target.value })
                            }
                            className="w-full px-3 py-2 rounded-lg border font-mono text-xs outline-none focus:border-[var(--org-accent)] resize-y"
                            style={{ background: "var(--org-surface)" }}
                          />
                        </label>

                        {editDraft.question_type === "interactive" && (
                          <label className="block space-y-1">
                            <span style={{ color: "var(--org-muted)" }}>交互画布 HTML</span>
                            <textarea
                              rows={6}
                              value={editDraft.interactive_html}
                              onChange={(e) =>
                                setEditDraft({
                                  ...editDraft,
                                  interactive_html: e.target.value,
                                })
                              }
                              className="w-full px-3 py-2 rounded-lg border font-mono text-xs outline-none focus:border-[var(--org-accent)] resize-y"
                              style={{ background: "var(--org-surface)" }}
                            />
                          </label>
                        )}

                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingQuestion(false);
                              setEditDraft(null);
                            }}
                            className="px-3 py-1.5 rounded-lg border cursor-pointer"
                            style={{ background: "var(--org-surface)" }}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={handleSaveEditQuestion}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-medium cursor-pointer"
                            style={{
                              background: "var(--org-accent)",
                              color: "var(--org-accent-fg)",
                            }}
                          >
                            <Save className="w-3.5 h-3.5" />
                            {savingEdit ? "保存中..." : "保存题目"}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Knowledge Points + Status Switcher + Round Delete */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {selectedQuestion.knowledge_points.map((kp) => (
                          <span
                            key={kp}
                            className="text-[11px] px-2 py-0.5 rounded-md border"
                            style={{
                              background: "var(--org-surface-subtle)",
                              color: "var(--org-muted)",
                            }}
                          >
                            #{kp}
                          </span>
                        ))}
                        {sourceCitations.map((cite) => (
                          <span
                            key={cite}
                            className="text-[11px] px-2 py-0.5 rounded-md"
                            style={{ color: "var(--org-muted)" }}
                          >
                            [{cite}]
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Sub-block 1: Stem (题干) */}
                  <section
                    className="rounded-2xl border overflow-hidden min-w-0"
                    style={{ background: "var(--org-surface)" }}
                  >
                    <div
                      className="min-h-[44px] px-3.5 py-2 border-b text-sm font-semibold flex items-center justify-between gap-2"
                      style={{ background: "var(--org-surface-subtle)" }}
                    >
                      <div className="flex items-center gap-2">
                        <FileText
                          className="w-4 h-4 shrink-0"
                          style={{ color: "var(--org-accent)" }}
                        />
                        <span>题干</span>
                      </div>

                      {/* Fused minimalist status selector: 未做 | 掌握 | 错题 */}
                      <div className="flex items-center gap-1 text-xs font-normal shrink-0">
                        {(["todo", "mastered", "wrong"] as const).map((st, idx) => {
                          const active = selectedQuestion.status === st;
                          const isWrongActive = active && st === "wrong";
                          return (
                            <span key={st} className="inline-flex items-center gap-1">
                              {idx > 0 && (
                                <span
                                  className="h-3 w-px shrink-0"
                                  style={{ background: "var(--org-border)" }}
                                />
                              )}
                              <button
                                type="button"
                                onClick={() => updateQuestion(selectedQuestion.id, { status: st })}
                                className="px-2 py-0.5 rounded-md cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                                style={{
                                  background: isWrongActive
                                    ? "#DC2626"
                                    : active
                                    ? "var(--org-accent-soft)"
                                    : "transparent",
                                  color: isWrongActive
                                    ? "#FFFFFF"
                                    : active
                                    ? "var(--org-accent)"
                                    : "var(--org-muted)",
                                  fontWeight: active ? 600 : 400,
                                }}
                              >
                                {STATUS_LABELS[st]}
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                    <div className="px-5 py-4 min-w-0 overflow-x-auto">
                      <MarkdownRenderer content={stemBlock?.content ?? "_无题干内容_"} />
                    </div>
                  </section>

                  {/* Unified Draggable Practice Area (all question types) */}
                  {interactivePlacement === "inline" ? (
                    <QuestionInteractivePanel
                      question={selectedQuestion}
                      placement={interactivePlacement}
                      onChangePlacement={(p) => setQuestionPanelPlacement("interactive", p)}
                    />
                  ) : !interactiveInSide ? (
                    <div
                      className="flex items-center justify-between px-3.5 py-2 rounded-xl border text-xs"
                      style={{
                        background: "var(--org-surface-subtle)",
                        color: "var(--org-muted)",
                      }}
                    >
                      <span>「作答区」已停靠至：{PLACEMENT_SHORT[interactivePlacement]}</span>
                      <button
                        type="button"
                        onClick={() => setQuestionPanelPlacement("interactive", "inline")}
                        className="text-xs font-medium cursor-pointer hover:underline"
                        style={{ color: "var(--org-accent)" }}
                      >
                        还原至题干下方
                      </button>
                    </div>
                  ) : null}

                  {/* Inline Idea Panel (or compact docked indicator pill) */}
                  {ideaPlacement === "inline" ? (
                    <QuestionIdeaPanel
                      question={selectedQuestion}
                      placement={ideaPlacement}
                      onChangePlacement={(p) => setQuestionPanelPlacement("idea", p)}
                    />
                  ) : !ideaInSide ? (
                    <div
                      className="flex items-center justify-between px-3.5 py-2 rounded-xl border text-xs"
                      style={{
                        background: "var(--org-surface-subtle)",
                        color: "var(--org-muted)",
                      }}
                    >
                      <span>「笔记」已停靠至：{PLACEMENT_SHORT[ideaPlacement]}</span>
                      <button
                        type="button"
                        onClick={() => setQuestionPanelPlacement("idea", "inline")}
                        className="text-xs font-medium cursor-pointer hover:underline"
                        style={{ color: "var(--org-accent)" }}
                      >
                        还原至题干下方
                      </button>
                    </div>
                  ) : null}

                  {/* Inline Answer Panel (or compact docked indicator pill) */}
                  {answerPlacement === "inline" ? (
                    <QuestionAnswerPanel
                      question={selectedQuestion}
                      placement={answerPlacement}
                      onChangePlacement={(p) => setQuestionPanelPlacement("answer", p)}
                    />
                  ) : !answerInSide ? (
                    <div
                      className="flex items-center justify-between px-3.5 py-2 rounded-xl border text-xs"
                      style={{
                        background: "var(--org-surface-subtle)",
                        color: "var(--org-muted)",
                      }}
                    >
                      <span>「解答」已停靠至：{PLACEMENT_SHORT[answerPlacement]}</span>
                      <button
                        type="button"
                        onClick={() => setQuestionPanelPlacement("answer", "inline")}
                        className="text-xs font-medium cursor-pointer hover:underline"
                        style={{ color: "var(--org-accent)" }}
                      >
                        还原至题干下方
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            {/* Composable Right-of-Stem Side Column (for side-top / side-bottom / side-tab) */}
            {showSideColumn && selectedQuestion && (
              <>
                <div
                  onPointerDown={startResizeSideColumn}
                  title="拖动调整题干与分栏宽度"
                  className="relative w-0 shrink-0 z-20 select-none"
                >
                  <div className="group absolute inset-y-0 -left-1.5 w-3 cursor-col-resize flex justify-center touch-none">
                    <div
                      className="h-full w-px"
                      style={{ background: "var(--org-border)" }}
                    />
                    <div
                      className="pointer-events-none absolute inset-y-0 w-[3px] opacity-0 group-hover:opacity-75 transition-opacity"
                      style={{ background: "var(--org-accent)" }}
                    />
                  </div>
                </div>

                <div
                  ref={sideColRef}
                  style={{ width: `${sideWidthPct}%`, background: "var(--org-surface)" }}
                  className="h-full shrink-0 flex flex-col min-w-[240px] min-h-0 overflow-hidden"
                >
                  {useSideTabs ? (
                    <>
                      <div
                        className="h-9 px-2 border-b flex items-center gap-1 shrink-0 select-none overflow-x-auto org-no-scrollbar"
                        style={{ background: "var(--org-bg)" }}
                      >
                        {sidePanels.map(({ key, label }) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setActiveSideTab(key)}
                            className="px-3 h-7 rounded-lg text-xs font-medium cursor-pointer transition-colors shrink-0"
                            style={{
                              background:
                                resolvedActiveSideTab === key
                                  ? "var(--org-surface)"
                                  : "transparent",
                              color:
                                resolvedActiveSideTab === key
                                  ? "var(--org-accent)"
                                  : "var(--org-muted)",
                              boxShadow:
                                resolvedActiveSideTab === key
                                  ? "inset 0 -2px 0 var(--org-accent)"
                                  : "none",
                            }}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <div className="flex-1 min-h-0 overflow-hidden">
                        {renderSideSubPanel(resolvedActiveSideTab)}
                      </div>
                    </>
                  ) : useSideVerticalSplit ? (
                    <>
                      <div
                        style={{ height: `${sideSplitPct}%` }}
                        className="min-h-0 overflow-hidden"
                      >
                        {renderSideSubPanel(sideTopPanels[0].key)}
                      </div>
                      <div
                        onPointerDown={startResizeSideVertical}
                        title="拖动调整上下比例"
                        className="relative h-0 shrink-0 z-20 select-none"
                      >
                        <div className="group absolute inset-x-0 -top-1.5 h-3 cursor-row-resize flex items-center touch-none">
                          <div
                            className="w-full h-px"
                            style={{ background: "var(--org-border)" }}
                          />
                          <div
                            className="pointer-events-none absolute inset-x-0 h-[3px] opacity-0 group-hover:opacity-75 transition-opacity"
                            style={{ background: "var(--org-accent)" }}
                          />
                        </div>
                      </div>
                      <div className="flex-1 min-h-0 overflow-hidden">
                        {renderSideSubPanel(sideBottomPanels[0].key)}
                      </div>
                    </>
                  ) : (
                    <div className="flex-1 min-h-0 overflow-hidden">
                      {renderSideSubPanel(sidePanels[0].key)}
                    </div>
                  )}
                </div>
              </>
            )}

            {/* Drag Drop-Zone Overlay inside Problem Detail */}
            {isDraggingQuestionSubPanel && (
              <div
                onDragOver={handleDetailDragOver}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDetailDropZone(null);
                  }
                }}
                onDrop={handleDetailDrop}
                className="absolute inset-0 z-40"
              >
                {detailDropZone && (
                  <div
                    className="pointer-events-none absolute rounded-xl border-2 flex items-center justify-center transition-all duration-100"
                    style={{
                      borderColor: "var(--org-accent)",
                      background: "color-mix(in srgb, var(--org-accent) 14%, transparent)",
                      left: detailDropZone === "inline" ? 12 : "56%",
                      right: detailDropZone === "inline" ? "46%" : 12,
                      top: detailDropZone === "side-bottom" ? "52%" : 12,
                      bottom: detailDropZone === "side-top" ? "52%" : 12,
                    }}
                  >
                    <span
                      className="px-3 py-1 rounded-full text-xs font-semibold shadow-sm"
                      style={{
                        background: "var(--org-accent)",
                        color: "var(--org-accent-fg)",
                      }}
                    >
                      {PLACEMENT_SHORT[detailDropZone]}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {isChapterScoped && chapterDetail && (
        <GenerateQuestionsModal
          open={quizModalOpen}
          chapter={chapterDetail}
          onClose={() => {
            setQuizModalOpen(false);
            setQuizReplaceRound(null);
          }}
          inChapterProblemBank
          replaceRoundNumber={quizReplaceRound}
        />
      )}
    </div>
  );
}
