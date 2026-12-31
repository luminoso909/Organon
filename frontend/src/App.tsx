import { useCallback, useEffect, useMemo, useState } from "react";
import { BookOpen, FolderOpen, Library, ListChecks, RefreshCw } from "lucide-react";
import { apiFetch } from "@/api/client";
import { AnnotationsPanel } from "@/components/annotations/AnnotationsPanel";
import { ChatPanel } from "@/components/chat/ChatPanel";
import { CommandPalette } from "@/components/common/CommandPalette";
import { ConfirmDialogHost } from "@/components/common/ConfirmDialog";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import { CoursesView } from "@/components/courses/CoursesView";
import { ChapterView } from "@/components/document/ChapterView";
import { FocusCapsule } from "@/components/focus/FocusCapsule";
import { DocumentViewerTab } from "@/components/kb/DocumentViewerTab";
import { KnowledgeBaseView } from "@/components/kb/KnowledgeBaseView";
import { LibraryView } from "@/components/library/LibraryView";
import { WorkbenchLayout } from "@/components/layout/WorkbenchLayout";
import { NotesView } from "@/components/notes/NotesView";
import { OnboardingModal } from "@/components/onboarding/OnboardingModal";
import { CourseOutlineView } from "@/components/outline/CourseOutlineView";
import { CreateCourseModal } from "@/components/outline/CreateCourseModal";
import { PersonalView } from "@/components/personal/PersonalView";
import { BackgroundQuizTray } from "@/components/problems/BackgroundQuizTray";
import { ProblemsView } from "@/components/problems/ProblemsView";
import {
  ActiveQuestionAnswerPanel,
  ActiveQuestionIdeaPanel,
  ActiveQuestionInteractivePanel,
} from "@/components/problems/QuestionSubPanels";
import { SettingsView } from "@/components/settings/SettingsView";
import { LeftSidebar } from "@/components/sidebar/LeftSidebar";
import { TerminalPanel } from "@/components/terminal/TerminalPanel";
import { applyThemeToDocument } from "@/lib/themeEngine";
import { useOrganonEvents } from "@/lib/useOrganonEvents";
import { useCourseStore } from "@/stores/courseStore";
import { useFocusStore } from "@/stores/focusStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useWorkspaceStore, type WorkbenchTab } from "@/stores/workspaceStore";
import type { CourseDifficulty, LibraryState } from "@/types/api";

const DIFFICULTY_TEXT: Record<CourseDifficulty, string> = {
  beginner: "入门",
  intermediate: "进阶",
  research: "研究",
};

export function App() {
  const loadSettings = useSettingsStore((s) => s.loadSettings);
  const settingsLoaded = useSettingsStore((s) => s.loaded);
  const onboardingCompleted = useSettingsStore(
    (s) => s.settings.general.onboarding_completed !== false
  );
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
  const activePrimaryTabId = useWorkspaceStore((s) => s.activePrimaryTabId);
  const leftCollapsed = useWorkspaceStore((s) => s.leftCollapsed);
  const leftWidth = useWorkspaceStore((s) => s.leftWidth);
  const toggleLeft = useWorkspaceStore((s) => s.toggleLeft);
  const settingsModalOpen = useWorkspaceStore((s) => s.settingsModalOpen);
  const closeSettingsModal = useWorkspaceStore((s) => s.closeSettingsModal);
  const [createModalOpen, setCreateModalOpen] = useState(false);

  useEffect(() => {
    if (!settingsModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeSettingsModal();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settingsModalOpen, closeSettingsModal]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [selectedTagFilter, setSelectedTagFilter] = useState<string | null>(null);
  const [overviewNotice, setOverviewNotice] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [refreshingSection, setRefreshingSection] = useState<
    "courses" | "kb" | "library" | "questions" | null
  >(null);
  const [libraryState, setLibraryState] = useState<LibraryState>({
    library_dir: "",
    folders: [],
    items: [],
  });

  const loadLibrary = useCallback(async () => {
    try {
      const data = await apiFetch<LibraryState>("/api/library");
      setLibraryState(data);
    } catch {
      // Ignore transient load errors on overview
    }
  }, []);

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

  const latestQuestions = useMemo(() => {
    return [...questions]
      .sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""))
      .slice(0, 5);
  }, [questions]);

  useOrganonEvents();

  useEffect(() => {
    loadSettings();
    loadCourses();
    loadKBDocs().catch(() => {});
    loadKBCategories().catch(() => {});
    loadQuestions().catch(() => {});
    loadLibrary().catch(() => {});
  }, [loadSettings, loadCourses, loadKBDocs, loadKBCategories, loadQuestions, loadLibrary]);

  useEffect(() => {
    if (activePrimaryTabId === "welcome") {
      loadLibrary().catch(() => {});
    }
  }, [activePrimaryTabId, loadLibrary]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      const { appearance } = useSettingsStore.getState().settings;
      if (appearance.mode === "system") {
        useSettingsStore.setState({ effectiveMode: applyThemeToDocument(appearance) });
      }
    };
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  // Global desktop/web keyboard shortcuts
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const el = target;
      const tag = el.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      if (el.isContentEditable) return true;
      if (el.closest(".xterm")) return true;
      return false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || isEditableTarget(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      // Allow Escape even when inputs are focused (handled by modals), only intercept shortcuts with mod/alt
      if (mod && !e.altKey) {
        // Cmd/Ctrl + Shift + W: Close all tabs in focused pane
        if (e.shiftKey && key === "w") {
          e.preventDefault();
          const ws = useWorkspaceStore.getState();
          ws.closeAllTabs(ws.focusedPaneId);
          return;
        }
        // Cmd/Ctrl + W: Close active tab in focused pane
        if (!e.shiftKey && key === "w") {
          e.preventDefault();
          const ws = useWorkspaceStore.getState();
          if (ws.activePrimaryTabId && ws.focusedPaneId) {
            ws.closeTab(ws.activePrimaryTabId, ws.focusedPaneId);
          }
          return;
        }
        // Cmd/Ctrl + B: Toggle left sidebar
        if (!e.shiftKey && key === "b") {
          e.preventDefault();
          useWorkspaceStore.getState().toggleLeft();
          return;
        }
        // Cmd/Ctrl + K: Global Command Palette
        if (!e.shiftKey && key === "k") {
          e.preventDefault();
          setPaletteOpen((v) => !v);
          return;
        }
        // Cmd/Ctrl + J or Cmd/Ctrl + \: Toggle right dock
        if (!e.shiftKey && (key === "j" || e.key === "\\")) {
          e.preventDefault();
          useWorkspaceStore.getState().toggleRight();
          return;
        }
        // Cmd/Ctrl + ,: Open Settings
        if (!e.shiftKey && e.key === ",") {
          e.preventDefault();
          useWorkspaceStore.getState().openTab({ id: "settings", kind: "settings", title: "设置" });
          return;
        }
        // Cmd/Ctrl + 1..6: Quick switch top-level views
        if (!e.shiftKey) {
          if (e.key === "1") {
            e.preventDefault();
            useWorkspaceStore.getState().openTab({ id: "courses", kind: "courses", title: "课程" });
            return;
          }
          if (e.key === "2") {
            e.preventDefault();
            useWorkspaceStore.getState().openTab({ id: "kb", kind: "kb", title: "知识库" });
            return;
          }
          if (e.key === "3") {
            e.preventDefault();
            useWorkspaceStore
              .getState()
              .openTab({ id: "library", kind: "library", title: "资料库" });
            return;
          }
          if (e.key === "4") {
            e.preventDefault();
            useWorkspaceStore
              .getState()
              .openTab({ id: "problems", kind: "problems", title: "练习题库" });
            return;
          }
          if (e.key === "5") {
            e.preventDefault();
            useWorkspaceStore.getState().openTab({ id: "notes", kind: "notes", title: "笔记" });
            return;
          }
          if (e.key === "6") {
            e.preventDefault();
            useWorkspaceStore.getState().openTab({ id: "private", kind: "private", title: "个人" });
            return;
          }
        }
        // Cmd/Ctrl + Shift + [ / ]: Previous / next tab
        if (e.shiftKey && (e.key === "[" || e.key === "{" || e.key === "]" || e.key === "}")) {
          e.preventDefault();
          const dir = e.key === "[" || e.key === "{" ? -1 : 1;
          useWorkspaceStore.getState().cycleTab(dir);
          return;
        }
      }

      // Alt + [ / ]: Previous / next tab (works reliably in browsers too)
      if (e.altKey && !mod) {
        if (e.key === "[") {
          e.preventDefault();
          useWorkspaceStore.getState().cycleTab(-1);
        } else if (e.key === "]") {
          e.preventDefault();
          useWorkspaceStore.getState().cycleTab(1);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const activeCourse = courses.find((c) => c.id === activeCourseId) ?? null;
  const uncategorizedCount = kbDocs.filter((d) => !d.category_id).length;

  useEffect(() => {
    useFocusStore.getState().bindCourse(activeCourse?.id ?? null, activeCourse?.title ?? "");
  }, [activeCourse?.id, activeCourse?.title]);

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

  const handleOverviewRefresh = async (target: "courses" | "kb" | "library" | "questions") => {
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
          text: `知识库已同步本地目录（导入 ${res.imported_count}，更新路径 ${res.updated_count}，清理失效 ${res.removed_count}）`,
        });
      } else if (target === "library") {
        const data = await apiFetch<LibraryState>("/api/library/refresh", { method: "POST" });
        setLibraryState(data);
        setOverviewNotice({
          ok: true,
          text: `资料库已重新扫描（共 ${data.folders.length} 个链接目录，${data.items.length} 个文档）`,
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

  const handleOverviewOpenLibraryItemFolder = async (e: React.MouseEvent, itemId: string) => {
    e.stopPropagation();
    setOverviewNotice(null);
    try {
      await apiFetch(`/api/library/items/${encodeURIComponent(itemId)}/open-folder`, {
        method: "POST",
      });
    } catch (err) {
      setOverviewNotice({ ok: false, text: String(err) });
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
    if (tab.kind === "courses") {
      return (
        <CoursesView
          courses={courses}
          onSelectCourse={handleSelectCourse}
          onCreateCourseClick={() => setCreateModalOpen(true)}
        />
      );
    }

    if (tab.kind === "library") {
      return <LibraryView />;
    }

    if (tab.kind === "library-doc" && tab.libraryItemId) {
      return <DocumentViewerTab key={tab.id} docId={tab.libraryItemId} source="library" />;
    }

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

    if (tab.kind === "kb-doc" && tab.docId) {
      return <DocumentViewerTab key={tab.id} docId={tab.docId} />;
    }

    if (tab.kind === "notes") {
      return <NotesView />;
    }

    if (tab.kind === "private") {
      return <PersonalView />;
    }

    if (tab.kind === "course-outline" && tab.courseId) {
      return <CourseOutlineView key={tab.courseId} courseId={tab.courseId} />;
    }

    if (tab.kind === "chapter" && tab.chapterId) {
      const resolvedCourseId = tab.courseId ?? activeCourseId ?? "";
      return (
        <ChapterView
          key={tab.chapterId}
          courseId={resolvedCourseId}
          chapterId={tab.chapterId}
        />
      );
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
                课程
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
                知识库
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

          {/* 3. Library (between Knowledge Base and Practice Problems) */}
          <section className="space-y-3">
            <div className="flex items-center justify-between border-b pb-2.5">
              <button
                type="button"
                onClick={() => openTab({ id: "library", kind: "library", title: "资料库" })}
                className="text-base font-semibold flex items-center gap-2 cursor-pointer hover:opacity-80 transition-opacity"
              >
                <Library className="w-4 h-4" style={{ color: "var(--org-accent)" }} />
                资料库
                <span
                  className="text-xs font-mono font-normal"
                  style={{ color: "var(--org-muted)" }}
                >
                  (前 {Math.min(5, libraryState.items.length)} / 共 {libraryState.items.length})
                </span>
              </button>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openTab({ id: "library", kind: "library", title: "资料库" })}
                  className="px-2.5 h-8 rounded-lg border text-xs cursor-pointer transition-colors hover:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
                >
                  全部
                </button>
                <button
                  type="button"
                  onClick={() => handleOverviewRefresh("library")}
                  disabled={refreshingSection === "library"}
                  title="刷新资料库"
                  className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer transition-colors hover:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface)" }}
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      refreshingSection === "library" ? "animate-spin" : ""
                    }`}
                  />
                </button>
              </div>
            </div>
            {libraryState.items.length === 0 ? (
              <button
                type="button"
                onClick={() => openTab({ id: "library", kind: "library", title: "资料库" })}
                className="w-full px-4 py-3 rounded-xl border text-left text-sm cursor-pointer hover:bg-[var(--org-hover)] transition-colors"
                style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
              >
                无（点击进入「资料库」链接本地文档或 Zotero 资源目录）
              </button>
            ) : (
              <div
                className="divide-y rounded-xl border overflow-hidden"
                style={{ background: "var(--org-surface)" }}
              >
                {libraryState.items.slice(0, 5).map((item) => (
                  <div
                    key={item.id}
                    onClick={() =>
                      openTab({
                        id: `library-doc:${item.id}`,
                        kind: "library-doc",
                        title: item.display_name,
                        libraryItemId: item.id,
                      })
                    }
                    className="flex items-center justify-between gap-3 px-4 py-3 text-sm cursor-pointer hover:bg-[var(--org-hover)] transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="truncate font-medium">{item.display_name}</span>
                      <span
                        className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded shrink-0"
                        style={{
                          background: "var(--org-surface-subtle)",
                          color: "var(--org-muted)",
                        }}
                      >
                        {item.file_ext.replace(/^\./, "")}
                      </span>
                      {!item.exists && (
                        <span className="text-[11px] text-red-500 shrink-0">文件失效</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleOverviewOpenLibraryItemFolder(e, item.id)}
                      title="打开文件所在目录"
                      className="p-1.5 rounded-lg border cursor-pointer hover:border-[var(--org-accent)] shrink-0"
                      style={{ background: "var(--org-surface-subtle)" }}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 4. Latest 5 Practice Problems */}
          <section className="space-y-3">
            <div className="flex items-center justify-between border-b pb-2.5">
              <button
                type="button"
                onClick={() => openTab({ id: "problems", kind: "problems", title: "练习题库" })}
                className="text-base font-semibold flex items-center gap-2 cursor-pointer hover:opacity-80 transition-opacity"
              >
                <ListChecks className="w-4 h-4" style={{ color: "var(--org-accent)" }} />
                练习题库
                <span className="text-xs font-mono font-normal" style={{ color: "var(--org-muted)" }}>
                  (最新 {Math.min(5, questions.length)} / 共 {questions.length})
                </span>
              </button>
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
            {latestQuestions.length === 0 ? (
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
                {latestQuestions.map((q) => (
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
        renderTabContent={(tab) => (
          <ErrorBoundary fallbackTitle="标签页内容渲染异常" resetKey={tab.id}>
            {renderTabContent(tab)}
          </ErrorBoundary>
        )}
        chatPanel={
          <ErrorBoundary fallbackTitle="AI 伴读面板异常，已安全隔离">
            <ChatPanel activeCourseId={activeCourseId} />
          </ErrorBoundary>
        }
        terminalPanel={
          <ErrorBoundary fallbackTitle="终端面板异常，已安全隔离">
            <TerminalPanel activeCourseId={activeCourseId} />
          </ErrorBoundary>
        }
        annotationsPanel={
          <ErrorBoundary fallbackTitle="批注面板异常，已安全隔离">
            <AnnotationsPanel mode="dock" />
          </ErrorBoundary>
        }
        questionIdeaPanel={<ActiveQuestionIdeaPanel compact />}
        questionAnswerPanel={<ActiveQuestionAnswerPanel compact />}
        questionInteractivePanel={<ActiveQuestionInteractivePanel compact />}
        mainOverlay={<FocusCapsule />}
        floatingOverlay={<BackgroundQuizTray />}
      />

      <CreateCourseModal
        open={createModalOpen}
        kbCategories={kbCategories}
        existingTags={allCourseTags.map(([t]) => t)}
        onClose={() => setCreateModalOpen(false)}
        onCreate={handleCreateCourse}
      />

      <OnboardingModal
        open={settingsLoaded && !onboardingCompleted}
        onComplete={() => {
          loadCourses();
          loadKBDocs().catch(() => {});
          loadQuestions().catch(() => {});
          loadLibrary().catch(() => {});
        }}
      />

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onSelectCourse={handleSelectCourse}
      />

      {settingsModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "rgba(15, 23, 42, 0.36)", backdropFilter: "blur(4px)" }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeSettingsModal();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="设置"
            className="w-[min(960px,92vw)] h-[min(740px,84vh)] rounded-2xl border shadow-2xl overflow-hidden"
            style={{ background: "var(--org-surface)", borderColor: "var(--org-border)" }}
          >
            <ErrorBoundary fallbackTitle="设置窗口异常">
              <SettingsView onClose={closeSettingsModal} />
            </ErrorBoundary>
          </div>
        </div>
      )}

      <ConfirmDialogHost />
    </>
  );
}
