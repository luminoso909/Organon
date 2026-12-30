import { useEffect, useMemo, useState } from "react";
import { BookOpen, FolderOpen, ListChecks, RefreshCw } from "lucide-react";
import { ChatPanel } from "@/components/chat/ChatPanel";
import { ConfirmDialogHost } from "@/components/common/ConfirmDialog";
import { ChapterView } from "@/components/document/ChapterView";
import { KnowledgeBaseView } from "@/components/kb/KnowledgeBaseView";
import { WorkbenchLayout } from "@/components/layout/WorkbenchLayout";
import { CourseOutlineView } from "@/components/outline/CourseOutlineView";
import { CreateCourseModal } from "@/components/outline/CreateCourseModal";
import { BackgroundQuizTray } from "@/components/problems/BackgroundQuizTray";
import { ProblemsView } from "@/components/problems/ProblemsView";
import {
  ActiveQuestionAnswerPanel,
  ActiveQuestionIdeaPanel,
  ActiveQuestionInteractivePanel,
} from "@/components/problems/QuestionSubPanels";
import { LeftSidebar } from "@/components/sidebar/LeftSidebar";
import { TerminalPanel } from "@/components/terminal/TerminalPanel";
import { useOrganonEvents } from "@/lib/useOrganonEvents";
import { useCourseStore } from "@/stores/courseStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useWorkspaceStore, type WorkbenchTab } from "@/stores/workspaceStore";
import type { CourseDifficulty } from "@/types/api";

const DIFFICULTY_TEXT: Record<CourseDifficulty, string> = {
  beginner: "入门",
  intermediate: "进阶",
  research: "研究",
};

export function App() {
  const loadSettings = useSettingsStore((s) => s.loadSettings);
  const courses = useCourseStore((s) => s.courses);
  const activeCourseId = useCourseStore((s) => s.activeCourseId);
  const kbDocs = useCourseStore((s) => s.kbDocs);
  const kbCategories = useCourseStore((s) => s.kbCategories);
  const questions = useCourseStore((s) => s.questions);
  const loadCourses = useCourseStore((s) => s.loadCourses);
  const loadKBDocs = useCourseStore((s) => s.loadKBDocs);
  const loadKBCategories = useCourseStore((s) => s.loadKBCategories);
  const loadQuestions = useCourseStore((s) => s.loadQuestions);
  const refreshCoursesFromDisk = useCourseStore((s) => s.refreshCoursesFromDisk);
  const refreshKBFromDisk = useCourseStore((s) => s.refreshKBFromDisk);
  const refreshQuestionsFromDisk = useCourseStore((s) => s.refreshQuestionsFromDisk);
  const openLocalFolder = useCourseStore((s) => s.openLocalFolder);
  const selectCourse = useCourseStore((s) => s.selectCourse);
  const createCourse = useCourseStore((s) => s.createCourse);
  const setSelectedQuestionId = useCourseStore((s) => s.setSelectedQuestionId);
  const openTab = useWorkspaceStore((s) => s.openTab);
  const leftCollapsed = useWorkspaceStore((s) => s.leftCollapsed);
  const leftWidth = useWorkspaceStore((s) => s.leftWidth);
  const toggleLeft = useWorkspaceStore((s) => s.toggleLeft);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [selectedTagFilter, setSelectedTagFilter] = useState<string | null>(null);
  const [overviewNotice, setOverviewNotice] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [refreshingSection, setRefreshingSection] = useState<
    "courses" | "kb" | "questions" | null
  >(null);

  const allCourseTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of courses) {
      for (const t of c.tags ?? []) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries());
  }, [courses]);

  const filteredCourses = useMemo(() => {
    if (!selectedTagFilter) return courses;
    return courses.filter((c) => (c.tags ?? []).includes(selectedTagFilter));
  }, [courses, selectedTagFilter]);

  useOrganonEvents();

  useEffect(() => {
    loadSettings();
    loadCourses();
    loadKBDocs().catch(() => {});
    loadKBCategories().catch(() => {});
    loadQuestions().catch(() => {});
  }, [loadSettings, loadCourses, loadKBDocs, loadKBCategories, loadQuestions]);

  const activeCourse = courses.find((c) => c.id === activeCourseId) ?? null;
  const uncategorizedCount = kbDocs.filter((d) => !d.category_id).length;

  const handleSelectCourse = (courseId: string) => {
    selectCourse(courseId);
    const target = courses.find((c) => c.id === courseId);
    if (target) {
      openTab({
        id: `outline:${target.id}`,
        kind: "course-outline",
        title: target.title,
        courseId: target.id,
      });
    }
  };

  const handleCreateCourse = async (payload: {
    title: string;
    brief: string;
    mounted_category_ids: string[];
    tags: string[];
    difficulty: CourseDifficulty;
  }) => {
    const created = await createCourse(payload);
    openTab({
      id: `outline:${created.id}`,
      kind: "course-outline",
      title: created.title,
      courseId: created.id,
    });
  };

  const handleOverviewRefresh = async (target: "courses" | "kb" | "questions") => {
    setRefreshingSection(target);
    setOverviewNotice(null);
    try {
      if (target === "courses") {
        const res = await refreshCoursesFromDisk();
        setOverviewNotice({
          ok: true,
          text: `课程已同步本地目录（导入 ${res.imported_count}，更新 ${res.updated_count}，清理失效 ${res.removed_count}）`,
        });
      } else if (target === "kb") {
        const res = await refreshKBFromDisk();
        setOverviewNotice({
          ok: true,
          text: `知识库已同步本地目录（更新路径 ${res.updated_count}，清理失效 ${res.removed_count}）`,
        });
      } else {
        const res = await refreshQuestionsFromDisk();
        setOverviewNotice({
          ok: true,
          text: `练习题库已同步本地目录（导入 ${res.imported_count}，清理失效 ${res.removed_count}）`,
        });
      }
    } catch (err) {
      setOverviewNotice({ ok: false, text: String(err) });
    } finally {
      setRefreshingSection(null);
    }
  };

  const handleOverviewOpenFolder = async (
    e: React.MouseEvent,
    type: "course" | "kb" | "question" | "courses_root" | "kb_root" | "questions_root",
    id?: string
  ) => {
    e.stopPropagation();
    setOverviewNotice(null);
    try {
      await openLocalFolder(type, id);
    } catch (err) {
      setOverviewNotice({ ok: false, text: String(err) });
    }
  };

  const renderTabContent = (tab: WorkbenchTab) => {
    if (tab.kind === "kb") {
      return (
        <KnowledgeBaseView
          onDocumentsChanged={() => {
            loadKBDocs().catch(() => {});
            loadKBCategories().catch(() => {});
          }}
        />
      );
    }

    if (tab.kind === "course-outline" && tab.courseId) {
      return <CourseOutlineView courseId={tab.courseId} />;
    }

    if (tab.kind === "chapter" && tab.chapterId) {
      const resolvedCourseId = tab.courseId ?? activeCourseId ?? "";
      return <ChapterView courseId={resolvedCourseId} chapterId={tab.chapterId} />;
    }

    if (tab.kind === "problems") {
      return (
        <ProblemsView
          key={tab.id}
          chapterId={tab.chapterId}
          courseId={tab.courseId}
        />
      );
    }

    if (tab.kind === "question-idea") {
      return <ActiveQuestionIdeaPanel />;
    }

    if (tab.kind === "question-answer") {
      return <ActiveQuestionAnswerPanel />;
    }

    if (tab.kind === "question-interactive") {
      return <ActiveQuestionInteractivePanel />;
    }

    // Minimal Overview Tab: All Courses / Global Knowledge Base / All Problems (each with Refresh & Open Folder)
    return (
      <div className="h-full overflow-y-auto px-6 py-8">
        <div className="org-content-container space-y-8">
          {overviewNotice && (
            <div
              className="text-sm px-4 py-2.5 rounded-xl border"
              style={{
                background: overviewNotice.ok
                  ? "var(--org-accent-soft)"
                  : "rgba(239, 68, 68, 0.08)",
                borderColor: overviewNotice.ok ? "var(--org-accent-ring)" : "#FCA5A5",
                color: overviewNotice.ok ? "var(--org-accent)" : "#DC2626",
              }}
            >
              {overviewNotice.text}
            </div>
          )}

          {/* 1. All Courses */}
          <section className="space-y-3">
            <div className="flex items-center justify-between border-b pb-2.5">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <BookOpen className="w-4 h-4" style={{ color: "var(--org-accent)" }} />
                全部课程
                <span className="text-xs font-mono font-normal" style={{ color: "var(--org-muted)" }}>
                  ({courses.length})
                </span>
              </h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={(e) => handleOverviewOpenFolder(e, "courses_root")}
                  title="打开目录"
                  className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer transition-colors hover:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface)" }}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleOverviewRefresh("courses")}
                  disabled={refreshingSection === "courses"}
                  title="刷新"
                  className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer transition-colors hover:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface)" }}
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      refreshingSection === "courses" ? "animate-spin" : ""
                    }`}
                  />
                </button>
              </div>
            </div>
            {allCourseTags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 max-h-28 overflow-y-auto py-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedTagFilter(null)}
                  className="text-xs px-2.5 py-1 rounded-full border cursor-pointer transition-colors"
                  style={{
                    background:
                      selectedTagFilter === null
                        ? "var(--org-accent-soft)"
                        : "var(--org-surface)",
                    borderColor:
                      selectedTagFilter === null ? "var(--org-accent)" : "var(--org-border)",
                    color:
                      selectedTagFilter === null ? "var(--org-accent)" : "var(--org-muted)",
                  }}
                >
                  全部 ({courses.length})
                </button>
                {allCourseTags.map(([tag, count]) => {
                  const active = selectedTagFilter === tag;
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setSelectedTagFilter(active ? null : tag)}
                      className="text-xs px-2.5 py-1 rounded-full border cursor-pointer transition-colors"
                      style={{
                        background: active ? "var(--org-accent-soft)" : "var(--org-surface)",
                        borderColor: active ? "var(--org-accent)" : "var(--org-border)",
                        color: active ? "var(--org-accent)" : "var(--org-fg)",
                      }}
                    >
                      #{tag} ({count})
                    </button>
                  );
                })}
              </div>
            )}
            {courses.length === 0 ? (
              <div className="text-sm py-3" style={{ color: "var(--org-muted)" }}>
                暂无课程，请在左侧栏点击「新建课程」。
              </div>
            ) : filteredCourses.length === 0 ? (
              <div className="text-sm py-3" style={{ color: "var(--org-muted)" }}>
                标签「#{selectedTagFilter}」下暂无课程。
              </div>
            ) : (
              <div
                className="divide-y rounded-xl border overflow-hidden"
                style={{ background: "var(--org-surface)" }}
              >
                {filteredCourses.map((c) => (
                  <div
                    key={c.id}
                    onClick={() => handleSelectCourse(c.id)}
                    className="w-full flex items-center justify-between px-4 py-3 text-left cursor-pointer hover:bg-[var(--org-hover)] transition-colors"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-medium truncate">{c.title}</span>
                        <span
                          className="text-[11px] px-2 py-0.5 rounded-full shrink-0"
                          style={{
                            background: "var(--org-surface-subtle)",
                            color: "var(--org-muted)",
                          }}
                        >
                          {DIFFICULTY_TEXT[c.difficulty ?? "intermediate"]}
                        </span>
                      </div>
                      {c.brief && (
                        <div className="text-xs truncate" style={{ color: "var(--org-muted)" }}>
                          {c.brief}
                        </div>
                      )}
                      {(c.tags ?? []).length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {(c.tags ?? []).map((tag) => (
                            <span
                              key={tag}
                              className="text-[11px] px-2 py-0.5 rounded-full"
                              style={{
                                background: "var(--org-accent-soft)",
                                color: "var(--org-accent)",
                              }}
                            >
                              #{tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-3 shrink-0 ml-4">
                      <span className="text-xs" style={{ color: "var(--org-muted)" }}>
                        {c.chapters.length} 章 · {c.mounted_category_ids.length} 类知识库
                      </span>
                      <button
                        type="button"
                        onClick={(e) => handleOverviewOpenFolder(e, "course", c.id)}
                        title="打开目录"
                        className="p-1.5 rounded-lg border cursor-pointer hover:border-[var(--org-accent)]"
                        style={{ background: "var(--org-surface-subtle)" }}
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 2. Global Knowledge Base (by Category) */}
          <section className="space-y-3">
            <div className="flex items-center justify-between border-b pb-2.5">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <FolderOpen className="w-4 h-4" style={{ color: "var(--org-accent)" }} />
                全局知识库
                <span className="text-xs font-mono font-normal" style={{ color: "var(--org-muted)" }}>
                  ({kbCategories.length} 类 · {kbDocs.length} 份
                  {uncategorizedCount > 0 ? ` · ${uncategorizedCount} 未分类` : ""})
                </span>
              </h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={(e) => handleOverviewOpenFolder(e, "kb_root")}
                  title="打开目录"
                  className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer transition-colors hover:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface)" }}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleOverviewRefresh("kb")}
                  disabled={refreshingSection === "kb"}
                  title="刷新"
                  className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer transition-colors hover:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface)" }}
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${refreshingSection === "kb" ? "animate-spin" : ""}`}
                  />
                </button>
              </div>
            </div>
            {kbCategories.length === 0 ? (
              <div className="text-sm py-3" style={{ color: "var(--org-muted)" }}>
                暂无知识库类别，请在左侧栏进入「知识库」建类并拖入 PDF / Markdown。
              </div>
            ) : (
              <div
                className="divide-y rounded-xl border overflow-hidden"
                style={{ background: "var(--org-surface)" }}
              >
                {kbCategories.map((cat) => (
                  <button
                    key={cat.id}
                    onClick={() => openTab({ id: "kb", kind: "kb", title: "知识库" })}
                    className="w-full flex items-center justify-between px-4 py-3 text-left cursor-pointer hover:bg-[var(--org-hover)] transition-colors"
                  >
                    <span className="text-sm font-medium">{cat.name}</span>
                    <span className="text-xs font-mono" style={{ color: "var(--org-muted)" }}>
                      {cat.doc_count} 份资料
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* 3. All Practice Problems */}
          <section className="space-y-3">
            <div className="flex items-center justify-between border-b pb-2.5">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <ListChecks className="w-4 h-4" style={{ color: "var(--org-accent)" }} />
                全部练习题
                <span className="text-xs font-mono font-normal" style={{ color: "var(--org-muted)" }}>
                  ({questions.length})
                </span>
              </h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={(e) => handleOverviewOpenFolder(e, "questions_root")}
                  title="打开目录"
                  className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer transition-colors hover:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface)" }}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleOverviewRefresh("questions")}
                  disabled={refreshingSection === "questions"}
                  title="刷新"
                  className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer transition-colors hover:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface)" }}
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      refreshingSection === "questions" ? "animate-spin" : ""
                    }`}
                  />
                </button>
              </div>
            </div>
            {questions.length === 0 ? (
              <button
                onClick={() => openTab({ id: "problems", kind: "problems", title: "练习题库" })}
                className="w-full px-4 py-3 rounded-xl border text-left text-sm cursor-pointer hover:bg-[var(--org-hover)] transition-colors"
                style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
              >
                当前暂无已归档题目
              </button>
            ) : (
              <div
                className="divide-y rounded-xl border overflow-hidden"
                style={{ background: "var(--org-surface)" }}
              >
                {questions.slice(0, 8).map((q) => (
                  <div
                    key={q.id}
                    onClick={() => {
                      setSelectedQuestionId(q.id);
                      if (q.chapter_id) {
                        openTab({
                          id: `problems:chapter:${q.chapter_id}`,
                          kind: "problems",
                          title: `Ch.${q.chapter_number} 题库`,
                          courseId: q.course_id,
                          chapterId: q.chapter_id,
                        });
                      } else {
                        openTab({ id: "problems", kind: "problems", title: "练习题库" });
                      }
                    }}
                    className="flex items-center justify-between gap-3 px-4 py-3 text-sm cursor-pointer hover:bg-[var(--org-hover)]"
                  >
                    <span className="truncate">
                      {q.course_title || q.course_id} · Ch.{q.chapter_number} · 第 {q.round_number} 轮 · {q.title} ({q.difficulty})
                    </span>
                    <button
                      type="button"
                      onClick={(e) => handleOverviewOpenFolder(e, "question", q.id)}
                      title="打开目录"
                      className="p-1.5 rounded-lg border cursor-pointer hover:border-[var(--org-accent)]"
                      style={{ background: "var(--org-surface-subtle)" }}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    );
  };

  return (
    <>
      <WorkbenchLayout
        sidebar={
          <LeftSidebar
            courses={courses}
            activeCourse={activeCourse}
            collapsed={leftCollapsed}
            expandedWidth={leftWidth}
            createModalOpen={createModalOpen}
            onToggleCollapse={toggleLeft}
            onSelectCourse={handleSelectCourse}
            onCreateCourseClick={() => setCreateModalOpen(true)}
          />
        }
        renderTabContent={renderTabContent}
        chatPanel={<ChatPanel activeCourseId={activeCourseId} />}
        terminalPanel={<TerminalPanel activeCourseId={activeCourseId} />}
        questionIdeaPanel={<ActiveQuestionIdeaPanel compact />}
        questionAnswerPanel={<ActiveQuestionAnswerPanel compact />}
        questionInteractivePanel={<ActiveQuestionInteractivePanel compact />}
        floatingOverlay={<BackgroundQuizTray />}
      />

      <CreateCourseModal
        open={createModalOpen}
        kbCategories={kbCategories}
        existingTags={allCourseTags.map(([t]) => t)}
        onClose={() => setCreateModalOpen(false)}
        onCreate={handleCreateCourse}
      />

      <ConfirmDialogHost />
    </>
  );
}
