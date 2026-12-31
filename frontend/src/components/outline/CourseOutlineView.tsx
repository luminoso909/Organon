import { useEffect, useMemo, useState } from "react";
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  FolderOpen,
  Globe,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
  Sparkles,
  Square,
  Tag,
  Trash2,
} from "lucide-react";
import { apiFetch } from "@/api/client";
import { ExportMenuButton } from "@/components/common/ExportMenuButton";
import { MarkdownRenderer } from "@/components/document/MarkdownRenderer";
import { TagEditor } from "@/components/outline/TagEditor";
import { dispatchTerminalCLITask, isTerminalCLIMode } from "@/lib/activeModel";
import {
  formatCourseMarkdown,
  triggerMarkdownDownload,
  triggerPdfPrint,
} from "@/lib/exportUtils";
import { confirmAction } from "@/stores/confirmStore";
import { useCourseStore } from "@/stores/courseStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import type { ChapterDetail, ChapterSummary, Course, CourseDifficulty } from "@/types/api";

const DIFFICULTY_OPTIONS: {
  value: CourseDifficulty;
  label: string;
  desc: string;
}[] = [
  { value: "beginner", label: "入门", desc: "概念直觉、前置过渡与基础示例" },
  { value: "intermediate", label: "进阶", desc: "系统原理、核心推导与工程实践" },
  { value: "research", label: "研究", desc: "严格证明、边界反例与前沿论文深度" },
];

interface CourseOutlineViewProps {
  courseId: string;
}

export function CourseOutlineView({ courseId }: CourseOutlineViewProps) {
  const courses = useCourseStore((s) => s.courses);
  const kbCategories = useCourseStore((s) => s.kbCategories);
  const outlineJob = useCourseStore((s) => s.outlineJobsByCourse[courseId] ?? null);
  const startOutlineJob = useCourseStore((s) => s.startOutlineJob);
  const cancelOutlineJob = useCourseStore((s) => s.cancelOutlineJob);
  const refreshCourse = useCourseStore((s) => s.refreshCourse);
  const refreshCoursesFromDisk = useCourseStore((s) => s.refreshCoursesFromDisk);
  const updateCourse = useCourseStore((s) => s.updateCourse);
  const deleteCourse = useCourseStore((s) => s.deleteCourse);
  const openLocalFolder = useCourseStore((s) => s.openLocalFolder);
  const openTab = useWorkspaceStore((s) => s.openTab);
  const settings = useSettingsStore((s) => s.settings);

  const course = courses.find((c) => c.id === courseId) ?? null;
  const savedInstruction =
    typeof course?.settings?.planning_instruction === "string"
      ? course.settings.planning_instruction
      : "";

  const [briefDraft, setBriefDraft] = useState(course?.brief ?? "");
  const [overviewDraft, setOverviewDraft] = useState(course?.overview_md ?? "");
  const [mountedCategoryIds, setMountedCategoryIds] = useState<string[]>(
    course?.mounted_category_ids ?? []
  );
  const [tagsDraft, setTagsDraft] = useState<string[]>(course?.tags ?? []);
  const [difficultyDraft, setDifficultyDraft] = useState<CourseDifficulty>(
    course?.difficulty ?? "intermediate"
  );
  const [extraInstruction, setExtraInstruction] = useState(savedInstruction);
  const [enableWeb, setEnableWeb] = useState(false);

  // When outline_status === "confirmed", default to clean Course Overview & TOC view
  const [editingConfirmed, setEditingConfirmed] = useState(false);

  const [cliPlanning, setCliPlanning] = useState(false);
  const [terminalNotice, setTerminalNotice] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [exportingCourse, setExportingCourse] = useState(false);
  const [archivingCourse, setArchivingCourse] = useState(false);

  const planning = cliPlanning || outlineJob?.status === "running";
  const planStatus = outlineJob?.status === "running" ? outlineJob.statusMsg : null;
  const planError = localError || (outlineJob?.status === "error" ? outlineJob.error : null);
  const setPlanError = setLocalError;

  const [editingChapters, setEditingChapters] = useState<
    Record<string, { title: string; summary_md: string }>
  >({});
  const [regenChapterId, setRegenChapterId] = useState<string | null>(null);
  const [savingChapterId, setSavingChapterId] = useState<string | null>(null);

  const allKnownTags = useMemo(() => {
    const set = new Set<string>();
    for (const c of courses) {
      for (const t of c.tags ?? []) {
        set.add(t);
      }
    }
    return Array.from(set);
  }, [courses]);

  useEffect(() => {
    setEditingConfirmed(false);
  }, [courseId]);

  useEffect(() => {
    if (!course) return;
    setBriefDraft(course.brief);
    setOverviewDraft(course.overview_md);
    setMountedCategoryIds(course.mounted_category_ids);
    setTagsDraft(course.tags ?? []);
    setDifficultyDraft(course.difficulty ?? "intermediate");
    if (typeof course.settings?.planning_instruction === "string") {
      setExtraInstruction(course.settings.planning_instruction);
    }
    const map: Record<string, { title: string; summary_md: string }> = {};
    for (const ch of course.chapters) {
      map[ch.id] = { title: ch.title, summary_md: ch.summary_md };
    }
    setEditingChapters(map);
  }, [course?.id, course?.updated_at]);

  if (!course) {
    return (
      <div className="p-8 text-sm" style={{ color: "var(--org-muted)" }}>
        课程不存在或已被移除，请在左侧栏点击刷新同步。
      </div>
    );
  }

  const isConfirmedView = course.outline_status === "confirmed" && !editingConfirmed;
  const difficultyMeta =
    DIFFICULTY_OPTIONS.find((opt) => opt.value === difficultyDraft) ?? DIFFICULTY_OPTIONS[1];
  const mountedCategoryObjects = kbCategories.filter((cat) =>
    mountedCategoryIds.includes(cat.id)
  );

  const handleExportCourse = async (format: "markdown" | "pdf") => {
    if (!course) return;
    setExportingCourse(true);
    try {
      const details: ChapterDetail[] = [];
      for (const ch of course.chapters) {
        try {
          const det = await apiFetch<ChapterDetail>(`/api/chapters/${encodeURIComponent(ch.id)}`);
          details.push(det);
        } catch {
          // Skip chapters that fail to load
        }
      }
      const md = formatCourseMarkdown(course, details);
      if (format === "pdf") {
        triggerPdfPrint(course.title, md);
      } else {
        triggerMarkdownDownload(`${course.title}.md`, md);
      }
    } finally {
      setExportingCourse(false);
    }
  };

  const handleArchiveCourse = async () => {
    if (!course) return;
    const ok = await confirmAction({
      title: `归档「${course.title}」`,
      description:
        "将把本课程的全部讲义、交互文件、批注与关联题库压缩为 .zip 保存至本地 archives 目录，并从日常活跃侧栏隐藏。后续随时可在「学习 → 已归档」中一键解压还原。",
      confirmLabel: "确认归档并压缩",
    });
    if (!ok) return;
    setArchivingCourse(true);
    setPlanError(null);
    try {
      await apiFetch(`/api/courses/${encodeURIComponent(course.id)}/archive`, {
        method: "POST",
      });
      await Promise.all([
        useCourseStore.getState().loadCourses(),
        useCourseStore.getState().loadQuestions(),
      ]);
      openTab({ id: "courses", kind: "courses", title: "课程" });
    } catch (err) {
      setPlanError(String(err));
    } finally {
      setArchivingCourse(false);
    }
  };

  const handleOpenFolder = async () => {
    setPlanError(null);
    try {
      await openLocalFolder("course", course.id);
    } catch (err) {
      setPlanError(String(err));
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setPlanError(null);
    try {
      await refreshCoursesFromDisk();
    } catch (err) {
      setPlanError(String(err));
    } finally {
      setRefreshing(false);
    }
  };

  const toggleCategory = async (catId: string) => {
    setPlanError(null);
    const next = mountedCategoryIds.includes(catId)
      ? mountedCategoryIds.filter((x) => x !== catId)
      : [...mountedCategoryIds, catId];
    setMountedCategoryIds(next);
    try {
      await updateCourse(course.id, { mounted_category_ids: next });
    } catch (err) {
      setPlanError(String(err));
    }
  };

  const handleTagsChange = async (next: string[]) => {
    setPlanError(null);
    setTagsDraft(next);
    try {
      await updateCourse(course.id, { tags: next });
    } catch (err) {
      setPlanError(String(err));
    }
  };

  const handleDifficultyChange = async (next: CourseDifficulty) => {
    setPlanError(null);
    setDifficultyDraft(next);
    try {
      await updateCourse(course.id, { difficulty: next });
    } catch (err) {
      setPlanError(String(err));
    }
  };

  const handleSaveMeta = async () => {
    setPlanError(null);
    try {
      await updateCourse(course.id, {
        brief: briefDraft,
        overview_md: overviewDraft,
        mounted_category_ids: mountedCategoryIds,
        tags: tagsDraft,
        difficulty: difficultyDraft,
        settings: {
          ...(course.settings ?? {}),
          planning_instruction: extraInstruction,
        },
      });
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 1800);
    } catch (err) {
      setPlanError(String(err));
    }
  };

  const handleGenerateOutline = async (reset = false) => {
    setPlanError(null);
    setTerminalNotice(null);
    try {
      const existingContent = reset ? "reset" : course.outline_protected ? "preserve" : undefined;
      if (existingContent) {
        const confirmed = await confirmAction({
          title: reset ? "永久重置课程大纲" : "保留已有章节并更新概览",
          description: reset
            ? "生成成功后将永久删除本课程的原章节正文、关联交互图、全部习题和章节批注。此操作不可撤销。"
            : "课程已有内容。本次只更新课程概览，保留所有章节、正文、习题和批注。",
          confirmLabel: reset ? "确认删除并重置" : "仅更新概览",
          danger: reset,
        });
        if (!confirmed) return;
      }
      await updateCourse(course.id, {
        brief: briefDraft,
        mounted_category_ids: mountedCategoryIds,
        tags: tagsDraft,
        difficulty: difficultyDraft,
        settings: {
          ...(course.settings ?? {}),
          planning_instruction: extraInstruction,
        },
      });
      if (isTerminalCLIMode(settings)) {
        setCliPlanning(true);
        try {
          const res = await dispatchTerminalCLITask({
            task_kind: "outline",
            course_id: course.id,
            params: { instruction: extraInstruction, existing_content: existingContent },
          });
          setTerminalNotice(
            `${res.summary}（${res.cli}）。可在右侧终端查看执行过程或随时接管，写盘后将自动热刷新。`
          );
        } finally {
          setCliPlanning(false);
        }
        return;
      }
      // Run SSE outline generation in global courseStore so switching tabs never loses progress
      startOutlineJob(course.id, course.title, {
        instruction: extraInstruction,
        enable_web_search: enableWeb,
        existing_content: existingContent,
      });
    } catch (err) {
      setPlanError(String(err));
    }
  };

  const handleDeleteCourse = async () => {
    const ok = await confirmAction({
      title: "删除整门课程",
      description: `确认永久删除课程「${course.title}」及其全部章节大纲、正文块与本地课程目录？此操作不可撤销。`,
      confirmLabel: "确认删除课程",
      danger: true,
    });
    if (!ok) return;
    await deleteCourse(course.id);
  };

  const handleSaveChapter = async (ch: ChapterSummary) => {
    const draft = editingChapters[ch.id];
    if (!draft) return;
    setSavingChapterId(ch.id);
    setPlanError(null);
    try {
      await apiFetch(`/api/chapters/${encodeURIComponent(ch.id)}`, {
        method: "PATCH",
        body: JSON.stringify(draft),
      });
      await refreshCourse(course.id);
    } catch (err) {
      setPlanError(String(err));
    } finally {
      setSavingChapterId(null);
    }
  };

  const handleRegenSummary = async (ch: ChapterSummary) => {
    setRegenChapterId(ch.id);
    setPlanError(null);
    try {
      await apiFetch(`/api/chapters/${encodeURIComponent(ch.id)}/summary/regenerate`, {
        method: "POST",
        body: JSON.stringify({ instruction: "" }),
      });
      await refreshCourse(course.id);
    } catch (err) {
      setPlanError(String(err));
    } finally {
      setRegenChapterId(null);
    }
  };

  const handleConfirmOutline = async () => {
    setPlanError(null);
    try {
      await apiFetch<Course>(`/api/courses/${encodeURIComponent(course.id)}/outline/confirm`, {
        method: "POST",
      });
      await refreshCourse(course.id);
      setEditingConfirmed(false);
    } catch (err) {
      setPlanError(String(err));
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-6">
      <div className="org-content-container space-y-6 pb-12">
        {/* Course Header */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b pb-4">
          <div className="flex items-start gap-3 min-w-0">
            <button
              type="button"
              onClick={() => openTab({ id: "courses", kind: "courses", title: "课程" })}
              title="返回课程列表"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] shrink-0 mt-0.5"
              style={{ color: "var(--org-fg)" }}
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-semibold tracking-tight">{course.title}</h1>
                <span
                  className="text-xs px-2.5 py-0.5 rounded-full font-medium"
                  style={{
                    background:
                      course.outline_status === "confirmed"
                        ? "var(--org-accent-soft)"
                        : "var(--org-surface-subtle)",
                    color:
                      course.outline_status === "confirmed"
                        ? "var(--org-accent)"
                        : "var(--org-muted)",
                  }}
                >
                  {course.outline_status === "confirmed" ? "已规划完毕" : "大纲规划中"}
                </span>
                <span
                  className="text-xs px-2.5 py-0.5 rounded-full font-medium"
                  style={{
                    background: "var(--org-surface-subtle)",
                    color: "var(--org-fg)",
                  }}
                >
                  难度：{difficultyMeta.label}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {course.outline_status === "confirmed" && (
              <>
                <button
                  type="button"
                  onClick={() => setEditingConfirmed((v) => !v)}
                  title={editingConfirmed ? "返回课程总览" : "调整规划"}
                  className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                  style={{
                    background: editingConfirmed ? "var(--org-accent-soft)" : undefined,
                    color: editingConfirmed ? "var(--org-accent)" : "var(--org-fg)",
                  }}
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
              </>
            )}
            <ExportMenuButton
              variant="bare"
              loading={exportingCourse}
              onExportMarkdown={() => handleExportCourse("markdown")}
              onExportPdf={() => handleExportCourse("pdf")}
            />
            <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
            <button
              type="button"
              onClick={handleArchiveCourse}
              disabled={archivingCourse}
              title="归档并压缩至 archives 目录"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] disabled:opacity-50"
              style={{ color: "var(--org-fg)" }}
            >
              {archivingCourse ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Archive className="w-4 h-4" />
              )}
            </button>
            <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
            <button
              type="button"
              onClick={handleOpenFolder}
              title="打开该课程本地文件夹"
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
              title="扫描本地路径刷新课程"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] disabled:opacity-50"
              style={{ color: "var(--org-fg)" }}
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>
            <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
            <button
              type="button"
              onClick={handleDeleteCourse}
              title="删除此课程"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
              style={{ color: "var(--org-fg)" }}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {planError && (
          <div className="text-sm text-red-600 bg-red-50/70 px-4 py-3 rounded-xl border border-red-200">
            {planError}
          </div>
        )}

        {/* ==================== CONFIRMED COURSE OVERVIEW VIEW ==================== */}
        {isConfirmedView ? (
          <div className="space-y-6">
            {/* Course Metadata Card */}
            <section
              className="rounded-xl border p-6 space-y-4"
              style={{ background: "var(--org-surface)" }}
            >
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
                <div
                  className="rounded-lg p-3.5 border space-y-1"
                  style={{ background: "var(--org-surface-subtle)" }}
                >
                  <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                    课程难度
                  </div>
                  <div className="font-semibold">{difficultyMeta.label}</div>
                  <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                    {difficultyMeta.desc}
                  </div>
                </div>

                <div
                  className="rounded-lg p-3.5 border space-y-1.5"
                  style={{ background: "var(--org-surface-subtle)" }}
                >
                  <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                    课程标签
                  </div>
                  {tagsDraft.length === 0 ? (
                    <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                      未设置标签
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {tagsDraft.map((t) => (
                        <span
                          key={t}
                          className="text-xs px-2 py-0.5 rounded-full"
                          style={{
                            background: "var(--org-accent-soft)",
                            color: "var(--org-accent)",
                          }}
                        >
                          #{t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div
                  className="rounded-lg p-3.5 border space-y-1.5"
                  style={{ background: "var(--org-surface-subtle)" }}
                >
                  <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                    知识库引用
                  </div>
                  {mountedCategoryObjects.length === 0 ? (
                    <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                      未挂载知识库类别
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {mountedCategoryObjects.map((cat) => (
                        <span
                          key={cat.id}
                          className="text-xs px-2.5 py-0.5 rounded-full border"
                          style={{ background: "var(--org-surface)" }}
                        >
                          {cat.name} ({cat.doc_count})
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {course.overview_md && (
                <div className="pt-3 border-t">
                  <MarkdownRenderer content={course.overview_md} className="text-sm" />
                </div>
              )}
            </section>

            {/* Clean Course Directory */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold flex items-center gap-2">
                  <BookOpen className="w-4 h-4" style={{ color: "var(--org-accent)" }} />
                  课程目录（{course.chapters.length} 章）
                </h2>
              </div>

              <div className="space-y-3">
                {course.chapters.map((ch) => (
                  <div
                    key={ch.id}
                    onClick={() =>
                      openTab({
                        id: `chapter:${ch.id}`,
                        kind: "chapter",
                        title: `${ch.chapter_number}. ${ch.title}`,
                        courseId: course.id,
                        chapterId: ch.id,
                      })
                    }
                    className="rounded-xl border p-5 space-y-2.5 cursor-pointer transition-all hover:border-[var(--org-accent)]"
                    style={{ background: "var(--org-surface)" }}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="text-xs font-mono px-2.5 py-0.5 rounded-md shrink-0"
                          style={{
                            background: "var(--org-surface-subtle)",
                            color: "var(--org-muted)",
                          }}
                        >
                          Ch.{ch.chapter_number}
                        </span>
                        <h3 className="text-base font-semibold truncate">{ch.title}</h3>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className="text-xs px-2.5 py-0.5 rounded-full"
                          style={{
                            background:
                              ch.status === "ready"
                                ? "var(--org-accent-soft)"
                                : "var(--org-surface-subtle)",
                            color:
                              ch.status === "ready"
                                ? "var(--org-accent)"
                                : "var(--org-muted)",
                          }}
                        >
                          {ch.status === "ready"
                            ? "已生成"
                            : ch.status === "generating"
                            ? "生成中"
                            : "未生成"}
                        </span>
                        <span
                          className="inline-flex items-center gap-1 text-xs font-medium"
                          style={{ color: "var(--org-accent)" }}
                        >
                          进入章节
                          <ArrowRight className="w-3.5 h-3.5" />
                        </span>
                      </div>
                    </div>
                    {ch.summary_md && (
                      <p
                        className="text-sm leading-relaxed whitespace-pre-wrap"
                        style={{ color: "var(--org-muted)" }}
                      >
                        {ch.summary_md}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </div>
        ) : (
          /* ==================== PLANNING VIEW (Strict 5-Row Layout) ==================== */
          <>
            <section
              className="rounded-2xl border p-6 space-y-6"
              style={{ background: "var(--org-surface)" }}
            >
              {/* Row 1: 课程简介 */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-sm font-semibold">课程简介</label>
                  <button
                    type="button"
                    onClick={handleSaveMeta}
                    className="text-xs inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md cursor-pointer hover:bg-[var(--org-hover)]"
                    style={{ color: "var(--org-accent)" }}
                  >
                    <Save className="w-3.5 h-3.5" />
                    {savedNotice ? "已保存" : "保存规划信息"}
                  </button>
                </div>
                <textarea
                  rows={6}
                  value={briefDraft}
                  onChange={(e) => setBriefDraft(e.target.value)}
                  placeholder="描述课程的学习目标、前置背景、期望达到的能力水平与教学风格..."
                  className="w-full min-h-[156px] px-4 py-3 rounded-xl border text-sm leading-relaxed outline-none focus:border-[var(--org-accent)] resize-y"
                  style={{ background: "var(--org-surface-subtle)" }}
                />
              </div>

              {/* Row 2: 详细规划 */}
              <div className="space-y-2 pt-5 border-t">
                <label className="text-sm font-semibold block">详细规划</label>
                <textarea
                  rows={5}
                  value={extraInstruction}
                  onChange={(e) => setExtraInstruction(e.target.value)}
                  placeholder="输入详细规划..."
                  className="w-full min-h-[136px] px-4 py-3 rounded-xl border text-sm leading-relaxed outline-none focus:border-[var(--org-accent)] resize-y"
                  style={{ background: "var(--org-surface-subtle)" }}
                />
              </div>

              {/* Row 3: 难度 */}
              <div className="space-y-2.5 pt-5 border-t">
                <label className="text-sm font-semibold block">难度</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {DIFFICULTY_OPTIONS.map((opt) => {
                    const active = difficultyDraft === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => handleDifficultyChange(opt.value)}
                        className="px-4 py-3 rounded-xl border text-left cursor-pointer transition-all"
                        style={{
                          background: active
                            ? "var(--org-accent-soft)"
                            : "var(--org-surface-subtle)",
                          borderColor: active ? "var(--org-accent)" : "var(--org-border)",
                          color: active ? "var(--org-accent)" : "var(--org-fg)",
                        }}
                      >
                        <div className="text-sm font-semibold">{opt.label}</div>
                        <div
                          className="text-xs mt-1 leading-snug"
                          style={{ color: active ? "var(--org-accent)" : "var(--org-muted)" }}
                        >
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Row 4: Left = 课程标签, Right = 知识库引用 */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-5 border-t">
                {/* Left: 课程标签 */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-sm font-semibold inline-flex items-center gap-1.5">
                      <Tag className="w-3.5 h-3.5" style={{ color: "var(--org-accent)" }} />
                      <span>课程标签</span>
                      <span
                        className="text-xs font-mono font-normal px-1.5 py-0.5 rounded-md"
                        style={{
                          background: "var(--org-surface-subtle)",
                          color: "var(--org-muted)",
                        }}
                      >
                        {tagsDraft.length}
                      </span>
                    </div>
                    <span className="text-xs" style={{ color: "var(--org-muted)" }}>
                      自动保存
                    </span>
                  </div>
                  <TagEditor
                    tags={tagsDraft}
                    onChange={handleTagsChange}
                    suggestions={allKnownTags}
                  />
                </div>

                {/* Right: 知识库引用 */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold">知识库引用</span>
                    <span className="text-xs font-mono" style={{ color: "var(--org-muted)" }}>
                      已选 {mountedCategoryIds.length} / {kbCategories.length} 类
                    </span>
                  </div>
                  <div
                    className="rounded-xl border p-3.5 min-h-[104px]"
                    style={{ background: "var(--org-surface-subtle)" }}
                  >
                    {kbCategories.length === 0 ? (
                      <div className="text-xs leading-relaxed" style={{ color: "var(--org-muted)" }}>
                        全局知识库尚未创建类别，请先前往左侧「知识库」建类并归档文件。
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {kbCategories.map((cat) => {
                          const active = mountedCategoryIds.includes(cat.id);
                          return (
                            <button
                              key={cat.id}
                              type="button"
                              onClick={() => toggleCategory(cat.id)}
                              className="text-sm px-3.5 py-1.5 rounded-full border cursor-pointer transition-colors"
                              style={{
                                background: active
                                  ? "var(--org-accent-soft)"
                                  : "var(--org-surface)",
                                borderColor: active
                                  ? "var(--org-accent)"
                                  : "var(--org-border)",
                                color: active ? "var(--org-accent)" : "var(--org-fg)",
                              }}
                            >
                              {active ? "✓ " : "+ "}
                              {cat.name} ({cat.doc_count})
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Row 5 (Bottom): Generate Action Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-5 border-t">
                <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableWeb}
                    onChange={(e) => setEnableWeb(e.target.checked)}
                    className="w-4 h-4 accent-[var(--org-accent)]"
                  />
                  <Globe className="w-4 h-4 opacity-70" />
                  <span title="Tavily 和 Brave 暂未开放">联网补充参考（DuckDuckGo）</span>
                </label>

                {course.outline_protected && !isTerminalCLIMode(settings) && (
                  <button
                    type="button"
                    disabled={planning}
                    onClick={() => handleGenerateOutline(true)}
                    className="text-sm text-red-600 cursor-pointer disabled:opacity-60"
                  >
                    重置并重新生成大纲…
                  </button>
                )}
                {outlineJob?.status === "running" ? (
                  <button
                    type="button"
                    onClick={() => cancelOutlineJob(course.id)}
                    className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl border text-sm font-semibold cursor-pointer shadow-xs transition-opacity hover:opacity-85"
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
                    onClick={() => handleGenerateOutline()}
                    disabled={planning}
                    className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl text-sm font-semibold cursor-pointer disabled:opacity-60 shadow-xs"
                    style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                  >
                    {planning ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Sparkles className="w-4 h-4" />
                    )}
                    {planning
                      ? "规划中..."
                      : course.outline_protected
                      ? "保留章节，仅更新概览"
                      : course.chapters.length > 0
                      ? "重新生成大纲"
                      : "生成课程大纲"}
                  </button>
                )}
              </div>

              {planStatus && (
                <div className="text-sm" style={{ color: "var(--org-accent)" }}>
                  {planStatus}
                </div>
              )}
              {terminalNotice && (
                <div
                  className="text-xs px-3.5 py-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2"
                  style={{
                    background: "var(--org-accent-soft)",
                    borderColor: "var(--org-accent-ring)",
                    color: "var(--org-accent)",
                  }}
                >
                  <span>{terminalNotice}</span>
                  <button
                    type="button"
                    onClick={handleRefresh}
                    className="px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer"
                    style={{ background: "var(--org-surface)" }}
                  >
                    立即同步刷新
                  </button>
                </div>
              )}
            </section>

            {/* Course Overview Draft */}
            {overviewDraft && (
              <section
                className="rounded-xl border p-5 space-y-2.5"
                style={{ background: "var(--org-surface)" }}
              >
                <div className="text-sm font-semibold">课程总体概览</div>
                <textarea
                  rows={5}
                  value={overviewDraft}
                  onChange={(e) => setOverviewDraft(e.target.value)}
                  onBlur={handleSaveMeta}
                  className="w-full min-h-[132px] px-4 py-3 rounded-xl border text-sm leading-relaxed outline-none focus:border-[var(--org-accent)] resize-y"
                  style={{ background: "var(--org-surface-subtle)" }}
                />
              </section>
            )}

            {/* Spacious Chapters HITL Cards (Screenshot 1 enlarged) */}
            {course.chapters.length > 0 && (
              <section className="space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-base font-semibold">
                    章节大纲（支持手动微调或 AI 局部重写单章概述）
                  </h2>
                  {course.outline_status !== "confirmed" && (
                    <button
                      type="button"
                      onClick={handleConfirmOutline}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium cursor-pointer"
                      style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      确认并冻结目录
                    </button>
                  )}
                </div>

                <div className="space-y-4">
                  {course.chapters.map((ch) => {
                    const draft = editingChapters[ch.id] ?? {
                      title: ch.title,
                      summary_md: ch.summary_md,
                    };
                    const isDirty = draft.title !== ch.title || draft.summary_md !== ch.summary_md;
                    return (
                      <div
                        key={ch.id}
                        className="rounded-2xl border p-5 space-y-3.5"
                        style={{ background: "var(--org-surface)" }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 flex-1 min-w-[260px]">
                            <span
                              className="text-xs font-mono px-2.5 py-1 rounded-md shrink-0"
                              style={{
                                background: "var(--org-surface-subtle)",
                                color: "var(--org-muted)",
                              }}
                            >
                              Ch.{ch.chapter_number}
                            </span>
                            <input
                              value={draft.title}
                              onChange={(e) =>
                                setEditingChapters((prev) => ({
                                  ...prev,
                                  [ch.id]: { ...draft, title: e.target.value },
                                }))
                              }
                              className="flex-1 text-base font-semibold bg-transparent border-b border-transparent focus:border-[var(--org-accent)] outline-none py-1"
                            />
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleRegenSummary(ch)}
                              disabled={regenChapterId === ch.id}
                              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border cursor-pointer"
                              style={{ background: "var(--org-surface-subtle)" }}
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 ${
                                  regenChapterId === ch.id ? "animate-spin" : ""
                                }`}
                              />
                              AI 重写概述
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openTab({
                                  id: `chapter:${ch.id}`,
                                  kind: "chapter",
                                  title: `${ch.chapter_number}. ${ch.title}`,
                                  courseId: course.id,
                                  chapterId: ch.id,
                                })
                              }
                              className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg font-medium cursor-pointer"
                              style={{
                                background: "var(--org-accent-soft)",
                                color: "var(--org-accent)",
                              }}
                            >
                              进入章节
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <textarea
                          rows={5}
                          value={draft.summary_md}
                          onChange={(e) =>
                            setEditingChapters((prev) => ({
                              ...prev,
                              [ch.id]: { ...draft, summary_md: e.target.value },
                            }))
                          }
                          className="w-full min-h-[132px] px-4 py-3 rounded-xl border text-sm leading-relaxed outline-none focus:border-[var(--org-accent)] resize-y"
                          style={{ background: "var(--org-surface-subtle)" }}
                        />

                        {isDirty && (
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => handleSaveChapter(ch)}
                              disabled={savingChapterId === ch.id}
                              className="inline-flex items-center gap-1.5 text-xs px-3.5 py-1.5 rounded-lg font-medium cursor-pointer"
                              style={{
                                background: "var(--org-accent)",
                                color: "var(--org-accent-fg)",
                              }}
                            >
                              <Save className="w-3.5 h-3.5" />
                              {savingChapterId === ch.id ? "保存中..." : "保存修改"}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
