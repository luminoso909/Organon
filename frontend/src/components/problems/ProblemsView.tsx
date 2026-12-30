import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark,
  CheckSquare,
  Download,
  FolderOpen,
  ListChecks,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { AutoHeightIframe } from "@/components/common/AutoHeightIframe";
import { MarkdownRenderer } from "@/components/document/MarkdownRenderer";
import { DOCK_DRAG_MIME } from "@/components/layout/RightDock";
import {
  QuestionAnswerPanel,
  QuestionIdeaPanel,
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

const TYPE_LABELS: Record<QuestionType, string> = {
  choice: "选择",
  problem: "大题",
  short_answer: "简答",
  essay: "论述",
  interactive: "交互",
  creative: "创新",
};

const DIFF_LABELS: Record<QuestionDifficulty, string> = {
  easy: "Easy",
  medium: "Medium",
  hard: "Hard",
  expert: "Expert",
};

const STATUS_LABELS: Record<"todo" | "mastered" | "wrong", string> = {
  todo: "未做",
  mastered: "已掌握",
  wrong: "错题",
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

export function ProblemsView() {
  const courses = useCourseStore((s) => s.courses);
  const questions = useCourseStore((s) => s.questions);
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
  const deleteChapterRound = useCourseStore((s) => s.deleteChapterRound);

  const ideaPlacement = useWorkspaceStore((s) => s.questionIdeaPlacement);
  const answerPlacement = useWorkspaceStore((s) => s.questionAnswerPlacement);
  const setQuestionPanelPlacement = useWorkspaceStore((s) => s.setQuestionPanelPlacement);
  const draggingDockPanel = useWorkspaceStore((s) => s.draggingDockPanel);
  const setDraggingDockPanel = useWorkspaceStore((s) => s.setDraggingDockPanel);

  const [courseFilter, setCourseFilter] = useState<string>("__all__");
  const [chapterFilter, setChapterFilter] = useState<string>("__all__");
  const [roundFilter, setRoundFilter] = useState<string>("__all__");
  const [diffFilter, setDiffFilter] = useState<string>("__all__");
  const [typeFilter, setTypeFilter] = useState<string>("__all__");
  const [statusFilter, setStatusFilter] = useState<string>("__all__");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [keyword, setKeyword] = useState("");

  // Resizable right side column inside Problem Detail (when idea or answer uses side-*)
  const [sideWidthPct, setSideWidthPct] = useState(44);
  const [sideSplitPct, setSideSplitPct] = useState(46);
  const [activeSideTab, setActiveSideTab] = useState<"idea" | "answer">("idea");
  const [detailDropZone, setDetailDropZone] = useState<
    "inline" | "side-top" | "side-bottom" | "side-tab" | null
  >(null);

  const detailContainerRef = useRef<HTMLDivElement | null>(null);
  const sideColRef = useRef<HTMLDivElement | null>(null);

  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Multi-select checkboxes + smart Select All / Deselect All state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  // Export popover state
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportIncludeAnswers, setExportIncludeAnswers] = useState(true);
  const [exportIncludeIdeas, setExportIncludeIdeas] = useState(true);
  const [exporting, setExporting] = useState(false);

  // Single-question regenerate & inline edit state
  const [regenOpen, setRegenOpen] = useState(false);
  const [regenInstruction, setRegenInstruction] = useState("");
  const [regenDifficulty, setRegenDifficulty] = useState<QuestionDifficulty>("medium");
  const [regenType, setRegenType] = useState<QuestionType>("problem");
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
      const valid = new Set(questions.map((q) => q.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [questions]);

  useEffect(() => {
    loadQuestions().catch(() => {});
  }, [loadQuestions]);

  const availableChapters = useMemo(() => {
    const map = new Map<string, { id: string; num: number; title: string }>();
    for (const q of questions) {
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
  }, [questions, courseFilter]);

  const availableRounds = useMemo(() => {
    const set = new Set<number>();
    for (const q of questions) {
      if (courseFilter !== "__all__" && q.course_id !== courseFilter) continue;
      if (chapterFilter !== "__all__" && q.chapter_id !== chapterFilter) continue;
      set.add(q.round_number);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [questions, courseFilter, chapterFilter]);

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
    return questions.filter((q) => {
      if (courseFilter !== "__all__" && q.course_id !== courseFilter) return false;
      if (chapterFilter !== "__all__" && q.chapter_id !== chapterFilter) return false;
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
  }, [
    questions,
    courseFilter,
    chapterFilter,
    roundFilter,
    diffFilter,
    typeFilter,
    statusFilter,
    flaggedOnly,
    keyword,
  ]);

  const selectedQuestion: QuestionUnitItem | null = useMemo(() => {
    if (filteredQuestions.length === 0) return null;
    return filteredQuestions.find((q) => q.id === selectedQuestionId) ?? filteredQuestions[0];
  }, [filteredQuestions, selectedQuestionId]);

  useEffect(() => {
    if (selectedQuestion && selectedQuestion.id !== selectedQuestionId) {
      setSelectedQuestionId(selectedQuestion.id);
    }
  }, [selectedQuestion, selectedQuestionId, setSelectedQuestionId]);

  useEffect(() => {
    setEditingQuestion(false);
    setEditDraft(null);
    setRegenOpen(false);
    if (selectedQuestion) {
      setRegenDifficulty(selectedQuestion.difficulty);
      setRegenType(selectedQuestion.question_type);
    }
  }, [selectedQuestion?.id]);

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

  const handleDeleteRound = async (chId: string, roundNum: number) => {
    const ok = await confirmAction({
      title: `删除第 ${roundNum} 轮整轮题目`,
      description: `确认永久删除本章第 ${roundNum} 轮的全部练习题？删除后后续轮次序号会自动前移顺延，此操作不可撤销。`,
      confirmLabel: "确认删除整轮",
      danger: true,
    });
    if (!ok) return;
    setError(null);
    setNotice(null);
    try {
      await deleteChapterRound(chId, roundNum);
      setNotice(`已删除第 ${roundNum} 轮全部题目，后续轮次序号已自动前移重排。`);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleRegenerateCurrent = async () => {
    if (!selectedQuestion) return;
    setRegeneratingId(selectedQuestion.id);
    setError(null);
    setNotice(null);
    try {
      const updated = await regenerateQuestion(selectedQuestion.id, {
        instruction: regenInstruction.trim(),
        difficulty: regenDifficulty,
        question_type: regenType,
      });
      setRegenOpen(false);
      setRegenInstruction("");
      setNotice(`已重新生成并审校题目「${updated.title}」。`);
    } catch (err) {
      setError(String(err));
    } finally {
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

  const handleExport = async (
    scope: "single" | "selected" | "round" | "chapter" | "all",
    override?: {
      question_id?: string;
      chapter_id?: string;
      round_number?: number;
    }
  ) => {
    setExporting(true);
    setExportMenuOpen(false);
    setError(null);
    setNotice(null);
    try {
      const targetChapterId =
        override?.chapter_id ??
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
      triggerMarkdownDownload(res.filename, res.markdown);
      setNotice(`已导出 ${res.count} 道题目至 Obsidian Markdown（${res.filename}）。`);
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

  // Drag-and-drop support right inside Problem Detail (drag 想法/答案 to right-top, right-bottom, right-tab, or inline)
  const isDraggingQuestionSubPanel =
    draggingDockPanel === "question-idea" || draggingDockPanel === "question-answer";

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
    if (raw !== "question-idea" && raw !== "question-answer") return;
    e.preventDefault();
    e.stopPropagation();
    const panelKey = raw === "question-idea" ? "idea" : "answer";
    const zone = detailDropZone ?? "side-top";
    setQuestionPanelPlacement(panelKey, zone);
    if (zone === "side-tab") setActiveSideTab(panelKey);
    setDetailDropZone(null);
    setDraggingDockPanel(null);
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
  const interactiveBlock = selectedQuestion?.blocks.find((b) => b.type === "interactive");
  const sourceMode = String(selectedQuestion?.extra_meta?.source_mode ?? "");
  const sourceCitations = Array.isArray(selectedQuestion?.extra_meta?.source_citations)
    ? (selectedQuestion?.extra_meta?.source_citations as string[])
    : [];

  const ideaInSide = isSidePlacement(ideaPlacement);
  const answerInSide = isSidePlacement(answerPlacement);
  const showSideColumn = ideaInSide || answerInSide;
  const bothSideTabbed =
    ideaInSide &&
    answerInSide &&
    (ideaPlacement === "side-tab" ||
      answerPlacement === "side-tab" ||
      ideaPlacement === answerPlacement);

  const sideTopPanel: "idea" | "answer" | null = !bothSideTabbed
    ? ideaPlacement === "side-top"
      ? "idea"
      : answerPlacement === "side-top"
      ? "answer"
      : null
    : null;
  const sideBottomPanel: "idea" | "answer" | null = !bothSideTabbed
    ? ideaPlacement === "side-bottom"
      ? "idea"
      : answerPlacement === "side-bottom"
      ? "answer"
      : null
    : null;

  return (
    <div className="h-full flex flex-col min-h-0 overflow-hidden">
      {/* Top Toolbar & Filters */}
      <div
        className="px-5 py-3 border-b space-y-2.5 shrink-0"
        style={{ background: "var(--org-bg)" }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ListChecks className="w-4 h-4" style={{ color: "var(--org-accent)" }} />
            <h1 className="text-base font-semibold tracking-tight">练习题库</h1>
            <span
              className="text-xs font-mono px-2 py-0.5 rounded-full"
              style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
            >
              {filteredQuestions.length} / {questions.length} 题
            </span>
          </div>

          <div className="flex items-center gap-2 relative">
            {chapterFilter !== "__all__" && roundFilter !== "__all__" && (
              <button
                type="button"
                onClick={() => handleDeleteRound(chapterFilter, Number(roundFilter))}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer border-red-300 text-red-600 hover:bg-red-50/60"
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除第 {roundFilter} 轮整轮
              </button>
            )}

            {/* Obsidian Markdown Export Dropdown */}
            <div className="relative">
              <button
                type="button"
                disabled={exporting || questions.length === 0}
                onClick={() => setExportMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-50"
                style={{ background: "var(--org-surface)" }}
              >
                {exporting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                导出 Markdown
              </button>

              {exportMenuOpen && (
                <div
                  className="absolute right-0 mt-1.5 w-60 rounded-xl border shadow-xl p-2 z-50 space-y-1 text-xs"
                  style={{ background: "var(--org-surface)" }}
                >
                  <div
                    className="px-2 py-1.5 border-b space-y-1.5"
                    style={{ color: "var(--org-muted)" }}
                  >
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={exportIncludeAnswers}
                        onChange={(e) => setExportIncludeAnswers(e.target.checked)}
                      />
                      <span>包含参考答案与解析</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={exportIncludeIdeas}
                        onChange={(e) => setExportIncludeIdeas(e.target.checked)}
                      />
                      <span>包含个人想法记录</span>
                    </label>
                  </div>

                  {selectedQuestion && (
                    <button
                      type="button"
                      onClick={() => handleExport("single")}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                    >
                      导出当前单题
                    </button>
                  )}

                  {selectedIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => handleExport("selected")}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer font-medium hover:bg-[var(--org-accent-soft)]"
                      style={{ color: "var(--org-accent)" }}
                    >
                      导出已勾选题目（{selectedIds.size} 题）
                    </button>
                  )}

                  {(chapterFilter !== "__all__" && roundFilter !== "__all__") ||
                  (selectedQuestion && selectedQuestion.chapter_id) ? (
                    <button
                      type="button"
                      onClick={() => handleExport("round")}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                    >
                      导出整轮题目（第{" "}
                      {roundFilter !== "__all__"
                        ? roundFilter
                        : selectedQuestion?.round_number ?? 1}{" "}
                      轮）
                    </button>
                  ) : null}

                  {chapterFilter !== "__all__" || selectedQuestion?.chapter_id ? (
                    <button
                      type="button"
                      onClick={() => handleExport("chapter")}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                    >
                      导出当前章节全部题目
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => handleExport("all")}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
                  >
                    导出全部题库（{questions.length} 题）
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => handleOpen("questions_root")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface)" }}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              题库目录
            </button>
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface)" }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
              刷新
            </button>
          </div>
        </div>

        {/* Multi-dimensional Filter Strip */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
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

          <select
            value={roundFilter}
            onChange={(e) => setRoundFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border outline-none cursor-pointer"
            style={{ background: "var(--org-surface)" }}
          >
            <option value="__all__">全部轮次</option>
            {availableRounds.map((rn) => (
              <option key={rn} value={String(rn)}>
                第 {rn} 轮
              </option>
            ))}
          </select>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border outline-none cursor-pointer"
            style={{ background: "var(--org-surface)" }}
          >
            <option value="__all__">全部题型</option>
            {(Object.keys(TYPE_LABELS) as QuestionType[]).map((k) => (
              <option key={k} value={k}>
                {TYPE_LABELS[k]}
              </option>
            ))}
          </select>

          <select
            value={diffFilter}
            onChange={(e) => setDiffFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border outline-none cursor-pointer"
            style={{ background: "var(--org-surface)" }}
          >
            <option value="__all__">全部难度</option>
            {(Object.keys(DIFF_LABELS) as QuestionDifficulty[]).map((k) => (
              <option key={k} value={k}>
                {DIFF_LABELS[k]}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border outline-none cursor-pointer"
            style={{ background: "var(--org-surface)" }}
          >
            <option value="__all__">全部状态</option>
            <option value="todo">未做</option>
            <option value="mastered">已掌握</option>
            <option value="wrong">错题</option>
          </select>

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

      {/* Master-Detail + Composable Sub-Panel Workspace */}
      {filteredQuestions.length === 0 ? (
        <div className="flex-1 flex items-center justify-center p-8">
          <div
            className="rounded-2xl border border-dashed p-10 text-center max-w-md space-y-2"
            style={{ background: "var(--org-surface-subtle)" }}
          >
            <div className="text-sm font-semibold">当前筛选下暂无练习题</div>
            <p className="text-xs leading-relaxed" style={{ color: "var(--org-muted)" }}>
              请打开任意课程章节，点击章节右上角的「生成练习题」图标按钮，即可按四档难度配比与多题型组合后台生成并审校章节精选习题。
            </p>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* LEFT MASTER LIST: Selection Toolbar + Strict 1-line compact rows with checkboxes */}
          <div
            className="w-[316px] lg:w-[360px] shrink-0 border-r flex flex-col min-h-0"
            style={{ background: "var(--org-bg)" }}
          >
            {/* Smart Select-All / Deselect-All & Batch Action Strip */}
            <div
              className="px-3 py-2 border-b flex items-center justify-between gap-2 text-xs shrink-0 select-none"
              style={{ background: "var(--org-surface-subtle)" }}
            >
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleToggleSelectAllOrNone}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer transition-colors hover:border-[var(--org-accent)]"
                  style={{
                    background: hasAnySelected ? "var(--org-accent-soft)" : "var(--org-surface)",
                    borderColor: hasAnySelected ? "var(--org-accent-ring)" : "var(--org-border)",
                    color: hasAnySelected ? "var(--org-accent)" : "var(--org-fg)",
                  }}
                >
                  {hasAnySelected ? (
                    <CheckSquare className="w-3.5 h-3.5" />
                  ) : (
                    <Square className="w-3.5 h-3.5" />
                  )}
                  <span>{hasAnySelected ? "全不选" : "全选"}</span>
                </button>

                {hasAnySelected && (
                  <span className="font-mono text-[11px]" style={{ color: "var(--org-accent)" }}>
                    已选 {selectedIds.size}
                  </span>
                )}
              </div>

              {hasAnySelected && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={exporting}
                    onClick={() => handleExport("selected")}
                    title={`导出已勾选的 ${selectedIds.size} 道题目`}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium cursor-pointer hover:border-[var(--org-accent)]"
                    style={{ background: "var(--org-surface)", color: "var(--org-accent)" }}
                  >
                    <Download className="w-3 h-3" />
                    导出
                  </button>
                  <button
                    type="button"
                    onClick={handleDeleteSelected}
                    title={`删除已勾选的 ${selectedIds.size} 道题目`}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-red-300 text-red-600 text-[11px] font-medium cursor-pointer hover:bg-red-50/70"
                    style={{ background: "var(--org-surface)" }}
                  >
                    <Trash2 className="w-3 h-3" />
                    删除
                  </button>
                </div>
              )}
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
                      C{q.chapter_number}·R{q.round_number}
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
                            ? "#EF4444"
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
          </div>

          {/* RIGHT DETAIL WORKSPACE (Stem Column + Optional Composable Side Column) */}
          <div
            ref={detailContainerRef}
            className="relative flex-1 min-w-0 flex overflow-hidden"
          >
            {/* Stem & Inline Panels Column */}
            <div className="flex-1 min-w-0 overflow-y-auto px-6 py-5">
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
                          {Boolean(selectedQuestion.review?.verified) && (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full"
                              style={{
                                background: "var(--org-surface-subtle)",
                                color: "var(--org-accent)",
                              }}
                              title={String(selectedQuestion.review?.notes ?? "已通过审校")}
                            >
                              <ShieldCheck className="w-3 h-3" />
                              已审校
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setRegenOpen((v) => !v);
                              setEditingQuestion(false);
                            }}
                            disabled={regeneratingId === selectedQuestion.id}
                            title="重新生成"
                            className="p-2 rounded-xl border cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-50"
                            style={{
                              background: regenOpen
                                ? "var(--org-accent-soft)"
                                : "var(--org-surface)",
                              color: regenOpen ? "var(--org-accent)" : "var(--org-fg)",
                            }}
                          >
                            {regeneratingId === selectedQuestion.id ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <Sparkles className="w-4 h-4" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              editingQuestion
                                ? (setEditingQuestion(false), setEditDraft(null))
                                : handleStartEditQuestion()
                            }
                            title="编辑"
                            className="p-2 rounded-xl border cursor-pointer hover:border-[var(--org-accent)]"
                            style={{
                              background: editingQuestion
                                ? "var(--org-accent-soft)"
                                : "var(--org-surface)",
                              color: editingQuestion ? "var(--org-accent)" : "var(--org-fg)",
                            }}
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              handleExport("single", { question_id: selectedQuestion.id })
                            }
                            title="导出"
                            className="p-2 rounded-xl border cursor-pointer hover:border-[var(--org-accent)]"
                            style={{ background: "var(--org-surface)" }}
                          >
                            <Download className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateQuestion(selectedQuestion.id, {
                                flagged: !selectedQuestion.flagged,
                              })
                            }
                            title={selectedQuestion.flagged ? "取消标记" : "标记"}
                            className="p-2 rounded-xl border cursor-pointer"
                            style={{
                              background: selectedQuestion.flagged
                                ? "var(--org-accent-soft)"
                                : "var(--org-surface)",
                              borderColor: selectedQuestion.flagged
                                ? "var(--org-accent)"
                                : "var(--org-border)",
                              color: selectedQuestion.flagged
                                ? "var(--org-accent)"
                                : "var(--org-muted)",
                            }}
                          >
                            <Bookmark
                              className="w-4 h-4"
                              fill={selectedQuestion.flagged ? "currentColor" : "none"}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpen("question", selectedQuestion.id)}
                            title="打开目录"
                            className="p-2 rounded-xl border cursor-pointer hover:border-[var(--org-accent)]"
                            style={{ background: "var(--org-surface)" }}
                          >
                            <FolderOpen className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteOne(selectedQuestion)}
                            title="删除"
                            className="p-2 rounded-xl border cursor-pointer hover:border-red-300 hover:text-red-600"
                            style={{ background: "var(--org-surface)" }}
                          >
                            <Trash2 className="w-4 h-4" />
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
                            {(Object.keys(TYPE_LABELS) as QuestionType[]).map((k) => (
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
                          <button
                            type="button"
                            disabled={regeneratingId === selectedQuestion.id}
                            onClick={handleRegenerateCurrent}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-medium cursor-pointer disabled:opacity-60"
                            style={{
                              background: "var(--org-accent)",
                              color: "var(--org-accent-fg)",
                            }}
                          >
                            {regeneratingId === selectedQuestion.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5" />
                            )}
                            {regeneratingId === selectedQuestion.id
                              ? "重生成审校中..."
                              : "重新生成"}
                          </button>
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
                              {(Object.keys(TYPE_LABELS) as QuestionType[]).map((k) => (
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

                      <div className="flex items-center gap-1.5">
                        {(["todo", "mastered", "wrong"] as const).map((st) => {
                          const active = selectedQuestion.status === st;
                          return (
                            <button
                              key={st}
                              type="button"
                              onClick={() => updateQuestion(selectedQuestion.id, { status: st })}
                              className="px-2.5 py-1 rounded-lg border text-xs cursor-pointer transition-colors"
                              style={{
                                background: active
                                  ? "var(--org-accent-soft)"
                                  : "var(--org-surface)",
                                borderColor: active ? "var(--org-accent)" : "var(--org-border)",
                                color: active ? "var(--org-accent)" : "var(--org-muted)",
                              }}
                            >
                              {STATUS_LABELS[st]}
                            </button>
                          );
                        })}
                        {selectedQuestion.chapter_id && (
                          <button
                            type="button"
                            onClick={() =>
                              handleDeleteRound(
                                selectedQuestion.chapter_id!,
                                selectedQuestion.round_number
                              )
                            }
                            title={`删除本章第 ${selectedQuestion.round_number} 轮全部题目`}
                            className="ml-1 px-2.5 py-1 rounded-lg border text-xs cursor-pointer hover:border-red-300 hover:text-red-600"
                            style={{ color: "var(--org-muted)" }}
                          >
                            删第 {selectedQuestion.round_number} 轮
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Sub-block 1: Stem (题干) */}
                  <section
                    className="rounded-2xl border overflow-hidden"
                    style={{ background: "var(--org-surface)" }}
                  >
                    <div
                      className="px-4 py-2.5 border-b text-xs font-semibold"
                      style={{ background: "var(--org-surface-subtle)" }}
                    >
                      题干
                    </div>
                    <div className="px-6 py-5">
                      <MarkdownRenderer content={stemBlock?.content ?? "_无题干内容_"} />
                    </div>
                  </section>

                  {/* Optional Interactive Question Canvas */}
                  {interactiveBlock && interactiveBlock.content.trim() && (
                    <section
                      className="rounded-2xl border overflow-hidden"
                      style={{ background: "var(--org-surface)" }}
                    >
                      <div
                        className="px-4 py-2.5 border-b text-xs font-semibold flex items-center justify-between"
                        style={{ background: "var(--org-surface-subtle)" }}
                      >
                        <span>交互作答区</span>
                        <span
                          className="font-mono text-[11px]"
                          style={{ color: "var(--org-muted)" }}
                        >
                          interactive.html
                        </span>
                      </div>
                      <AutoHeightIframe
                        title={selectedQuestion.title}
                        html={interactiveBlock.content}
                        minHeight={260}
                        maxHeight={3200}
                      />
                    </section>
                  )}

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
                      <span>「想法与解法」已停靠至：{PLACEMENT_SHORT[ideaPlacement]}</span>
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
                      <span>「标准答案」已停靠至：{PLACEMENT_SHORT[answerPlacement]}</span>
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
                  {bothSideTabbed ? (
                    <>
                      <div
                        className="h-9 px-2 border-b flex items-center gap-1 shrink-0 select-none"
                        style={{ background: "var(--org-bg)" }}
                      >
                        {(
                          [
                            ["idea", "想法与解法"],
                            ["answer", "标准答案"],
                          ] as const
                        ).map(([k, label]) => (
                          <button
                            key={k}
                            type="button"
                            onClick={() => setActiveSideTab(k)}
                            className="px-3 h-7 rounded-lg text-xs font-medium cursor-pointer transition-colors"
                            style={{
                              background:
                                activeSideTab === k ? "var(--org-surface)" : "transparent",
                              color:
                                activeSideTab === k ? "var(--org-accent)" : "var(--org-muted)",
                              boxShadow:
                                activeSideTab === k
                                  ? "inset 0 -2px 0 var(--org-accent)"
                                  : "none",
                            }}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <div className="flex-1 min-h-0 overflow-hidden">
                        {activeSideTab === "idea" ? (
                          <QuestionIdeaPanel
                            question={selectedQuestion}
                            placement={ideaPlacement}
                            onChangePlacement={(p) => setQuestionPanelPlacement("idea", p)}
                            compact
                            fillHeight
                          />
                        ) : (
                          <QuestionAnswerPanel
                            question={selectedQuestion}
                            placement={answerPlacement}
                            onChangePlacement={(p) => setQuestionPanelPlacement("answer", p)}
                            compact
                            fillHeight
                          />
                        )}
                      </div>
                    </>
                  ) : sideTopPanel && sideBottomPanel ? (
                    <>
                      <div
                        style={{ height: `${sideSplitPct}%` }}
                        className="min-h-0 overflow-hidden"
                      >
                        {sideTopPanel === "idea" ? (
                          <QuestionIdeaPanel
                            question={selectedQuestion}
                            placement={ideaPlacement}
                            onChangePlacement={(p) => setQuestionPanelPlacement("idea", p)}
                            compact
                            fillHeight
                          />
                        ) : (
                          <QuestionAnswerPanel
                            question={selectedQuestion}
                            placement={answerPlacement}
                            onChangePlacement={(p) => setQuestionPanelPlacement("answer", p)}
                            compact
                            fillHeight
                          />
                        )}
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
                        {sideBottomPanel === "idea" ? (
                          <QuestionIdeaPanel
                            question={selectedQuestion}
                            placement={ideaPlacement}
                            onChangePlacement={(p) => setQuestionPanelPlacement("idea", p)}
                            compact
                            fillHeight
                          />
                        ) : (
                          <QuestionAnswerPanel
                            question={selectedQuestion}
                            placement={answerPlacement}
                            onChangePlacement={(p) => setQuestionPanelPlacement("answer", p)}
                            compact
                            fillHeight
                          />
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="flex-1 min-h-0 overflow-hidden">
                      {ideaInSide ? (
                        <QuestionIdeaPanel
                          question={selectedQuestion}
                          placement={ideaPlacement}
                          onChangePlacement={(p) => setQuestionPanelPlacement("idea", p)}
                          compact
                          fillHeight
                        />
                      ) : (
                        <QuestionAnswerPanel
                          question={selectedQuestion}
                          placement={answerPlacement}
                          onChangePlacement={(p) => setQuestionPanelPlacement("answer", p)}
                          compact
                          fillHeight
                        />
                      )}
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
    </div>
  );
}
