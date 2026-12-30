import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Cpu,
  Database,
  FileCode2,
  FileText,
  FolderOpen,
  GraduationCap,
  ListChecks,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings,
  Terminal as TerminalIcon,
} from "lucide-react";
import { getActiveModelSummary } from "@/lib/activeModel";
import { useCourseStore } from "@/stores/courseStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import type { ChapterStatus, Course } from "@/types/api";

interface LeftSidebarProps {
  courses: Course[];
  activeCourse: Course | null;
  collapsed: boolean;
  expandedWidth: number;
  createModalOpen?: boolean;
  onToggleCollapse: () => void;
  onSelectCourse: (courseId: string) => void;
  onCreateCourseClick: () => void;
}

function StatusDot({ status }: { status: ChapterStatus }) {
  const color =
    status === "ready"
      ? "var(--org-accent)"
      : status === "generating"
      ? "#D97706"
      : "var(--org-border-strong)";
  return (
    <span
      className={`w-2 h-2 rounded-full shrink-0 ${status === "generating" ? "animate-pulse" : ""}`}
      style={{ backgroundColor: color }}
      title={status}
    />
  );
}

export function LeftSidebar({
  courses,
  activeCourse,
  collapsed,
  expandedWidth,
  createModalOpen = false,
  onToggleCollapse,
  onSelectCourse,
  onCreateCourseClick,
}: LeftSidebarProps) {
  const openTab = useWorkspaceStore((s) => s.openTab);
  const activePrimaryTabId = useWorkspaceStore((s) => s.activePrimaryTabId);
  const setActiveSettingsSection = useWorkspaceStore((s) => s.setActiveSettingsSection);
  const settings = useSettingsStore((s) => s.settings);
  const refreshCoursesFromDisk = useCourseStore((s) => s.refreshCoursesFromDisk);
  const openLocalFolder = useCourseStore((s) => s.openLocalFolder);

  const activeModelInfo = getActiveModelSummary(settings);

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [expandedChapterIds, setExpandedChapterIds] = useState<Record<string, boolean>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [sidebarError, setSidebarError] = useState<string | null>(null);
  const [modelBubblePos, setModelBubblePos] = useState<{ top: number; left: number } | null>(null);
  const railModelBtnRef = useRef<HTMLButtonElement | null>(null);
  const modelBubbleRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!collapsed) setModelBubblePos(null);
  }, [collapsed]);

  useEffect(() => {
    if (!modelBubblePos) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        (modelBubbleRef.current && target && modelBubbleRef.current.contains(target)) ||
        (railModelBtnRef.current && target && railModelBtnRef.current.contains(target))
      ) {
        return;
      }
      setModelBubblePos(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModelBubblePos(null);
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [modelBubblePos]);

  const handleToggleCollapsedModelBubble = () => {
    if (modelBubblePos) {
      setModelBubblePos(null);
      return;
    }
    const rect = railModelBtnRef.current?.getBoundingClientRect();
    if (!rect) return;
    setModelBubblePos({
      top: Math.max(12, Math.min(rect.top + rect.height / 2, window.innerHeight - 64)),
      left: rect.right + 10,
    });
  };

  useEffect(() => {
    if (activeCourse) {
      setExpandedIds((prev) =>
        prev[activeCourse.id] === undefined ? { ...prev, [activeCourse.id]: true } : prev
      );
    }
  }, [activeCourse?.id]);

  const toggleExpand = (courseId: string) => {
    setExpandedIds((prev) => ({ ...prev, [courseId]: !prev[courseId] }));
  };

  const toggleChapterExpand = (e: React.MouseEvent, chapterId: string) => {
    e.stopPropagation();
    setExpandedChapterIds((prev) => ({ ...prev, [chapterId]: !prev[chapterId] }));
  };

  const handleRefreshCourses = async () => {
    setRefreshing(true);
    setSidebarError(null);
    try {
      await refreshCoursesFromDisk();
    } catch (err) {
      setSidebarError(String(err));
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenCourseFolder = async (e: React.MouseEvent, courseId: string) => {
    e.stopPropagation();
    setSidebarError(null);
    try {
      await openLocalFolder("course", courseId);
    } catch (err) {
      setSidebarError(String(err));
    }
  };

  const openOverview = () => openTab({ id: "welcome", kind: "welcome", title: "总览" });

  return (
    <aside
      className="relative h-full w-full border-r select-none overflow-hidden"
      style={{ background: "var(--org-bg)" }}
    >
      {/* 1. Collapsed Slim Vertical Icon Rail (56px wide) */}
      <div
        aria-hidden={!collapsed}
        className="absolute inset-y-0 left-0 w-14 flex flex-col items-center transition-opacity duration-200"
        style={{
          opacity: collapsed ? 1 : 0,
          pointerEvents: collapsed ? "auto" : "none",
        }}
      >
        {/* Top: Expand Button */}
        <div className="h-11 w-full border-b flex items-center justify-center shrink-0">
          <button
            type="button"
            onClick={onToggleCollapse}
            title="展开左侧栏"
            className="org-nav-btn org-nav-muted w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer"
          >
            <PanelLeftOpen className="w-[18px] h-[18px]" />
          </button>
        </div>

        {/* Upper Vertical Navigation Icons: 课程 · 知识库 · 练习题库 (pixel-locked to expanded nav) */}
        <div className="flex-1 w-full py-2.5 flex flex-col items-center gap-1">
          <button
            type="button"
            onClick={openOverview}
            data-active={activePrimaryTabId === "welcome" ? "true" : "false"}
            title="课程"
            className="org-nav-btn w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer"
          >
            <GraduationCap className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => openTab({ id: "kb", kind: "kb", title: "知识库" })}
            data-active={activePrimaryTabId === "kb" ? "true" : "false"}
            title="知识库"
            className="org-nav-btn w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer"
          >
            <Database className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => openTab({ id: "problems", kind: "problems", title: "练习题库" })}
            data-active={activePrimaryTabId === "problems" ? "true" : "false"}
            title="练习题库"
            className="org-nav-btn w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer"
          >
            <ListChecks className="w-4 h-4" />
          </button>
        </div>

        {/* Bottom: Active CLI / Model Icon (above Settings) + Settings Icon (pixel-locked to expanded footer) */}
        <div className="w-full py-2.5 border-t flex flex-col items-center gap-1 shrink-0">
          <button
            ref={railModelBtnRef}
            type="button"
            onClick={handleToggleCollapsedModelBubble}
            data-active={modelBubblePos ? "true" : "false"}
            title={activeModelInfo.label}
            className="org-nav-btn org-nav-muted w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer"
          >
            {activeModelInfo.engine === "cli" ? (
              <TerminalIcon className="w-4 h-4" />
            ) : (
              <Cpu className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={() => openTab({ id: "settings", kind: "settings", title: "设置" })}
            data-active={activePrimaryTabId === "settings" ? "true" : "false"}
            title="设置"
            className="org-nav-btn org-nav-muted w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 2. Expanded Full Sidebar */}
      <div
        aria-hidden={collapsed}
        className="h-full flex flex-col transition-opacity duration-150"
        style={{
          width: collapsed ? expandedWidth : "100%",
          minWidth: collapsed ? expandedWidth : 200,
          opacity: collapsed ? 0 : 1,
          pointerEvents: collapsed ? "none" : "auto",
        }}
      >
        {/* Brand Header (h-11 aligned with TabPane & RightDock): Clickable bold Ω Organon (no hover tint) + Collapse Button */}
        <div className="h-11 px-2.5 flex items-center justify-between gap-2 border-b shrink-0">
          <button
            type="button"
            onClick={openOverview}
            title="回到总览页面"
            className="flex items-center gap-2 px-1.5 py-1 cursor-pointer select-none min-w-0 bg-transparent border-0"
            style={{ color: "var(--org-fg)" }}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
              className="w-[18px] h-[18px] shrink-0"
            >
              <path
                d="M3.6 19.2H9.1V17L5.3 13.7V8.6L9 4.8H15L18.7 8.6V13.7L14.9 17V19.2H20.4"
                stroke="currentColor"
                strokeWidth="2.45"
                strokeLinecap="square"
                strokeLinejoin="miter"
                strokeMiterlimit="3"
              />
            </svg>
            <span className="font-semibold text-[14.5px] tracking-[-0.02em] truncate">
              Organon
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleCollapse}
            title="隐藏左侧栏"
            className="org-icon-btn w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer shrink-0"
          >
            <PanelLeftClose className="w-4 h-4" />
          </button>
        </div>

        {/* Top Navigation (Strict Order: 课程 -> 知识库 -> 练习题库; pixel-locked to collapsed rail) */}
        <div className="p-2.5 flex flex-col gap-1 border-b shrink-0">
          <button
            type="button"
            onClick={openOverview}
            data-active={activePrimaryTabId === "welcome" ? "true" : "false"}
            className="org-nav-btn w-full h-10 flex items-center gap-2.5 px-3 rounded-xl text-sm font-medium cursor-pointer"
          >
            <GraduationCap className="w-4 h-4 shrink-0" />
            <span>课程</span>
          </button>

          <button
            type="button"
            onClick={() => openTab({ id: "kb", kind: "kb", title: "知识库" })}
            data-active={activePrimaryTabId === "kb" ? "true" : "false"}
            className="org-nav-btn w-full h-10 flex items-center gap-2.5 px-3 rounded-xl text-sm font-medium cursor-pointer"
          >
            <Database className="w-4 h-4 shrink-0" />
            <span>知识库</span>
          </button>

          <button
            type="button"
            onClick={() => openTab({ id: "problems", kind: "problems", title: "练习题库" })}
            data-active={activePrimaryTabId === "problems" ? "true" : "false"}
            className="org-nav-btn w-full h-10 flex items-center gap-2.5 px-3 rounded-xl text-sm font-medium cursor-pointer"
          >
            <ListChecks className="w-4 h-4 shrink-0" />
            <span>练习题库</span>
          </button>
        </div>

        {/* Course Workspace Header + Prominent "+ 新建课程" Button */}
        <div className="px-3 pt-3.5 pb-2 space-y-2.5 shrink-0">
          <div className="flex items-center justify-between px-1">
            <span
              className="text-xs font-semibold uppercase tracking-wider"
              style={{ color: "var(--org-muted)" }}
            >
              课程工作区 ({courses.length})
            </span>
            <button
              type="button"
              onClick={handleRefreshCourses}
              disabled={refreshing}
              title="扫描本地课程路径并刷新"
              className="org-icon-btn p-1 rounded-md cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>

          <button
            type="button"
            onClick={onCreateCourseClick}
            data-active={createModalOpen ? "true" : "false"}
            className="org-create-course-btn w-full flex items-center gap-2.5 px-4 py-2.5 rounded-xl text-sm font-medium cursor-pointer"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span>新建课程</span>
          </button>

          {sidebarError && (
            <div className="text-xs px-2.5 py-2 rounded-lg border border-red-300 text-red-600 bg-red-50/70 break-words">
              {sidebarError}
            </div>
          )}
        </div>

        {/* Expandable Course -> Chapters Tree */}
        <div className="flex-1 min-h-0 overflow-y-auto px-2.5 py-1 space-y-1">
          {courses.length === 0 ? (
            <div className="px-3 py-4 text-xs text-center" style={{ color: "var(--org-muted)" }}>
              暂无课程，点击上方「新建课程」开始
            </div>
          ) : (
            courses.map((course) => {
              const expanded = Boolean(expandedIds[course.id]);
              const courseTabId = `outline:${course.id}`;
              const isCourseTabActive = activePrimaryTabId === courseTabId;

              return (
                <div key={course.id} className="space-y-0.5">
                  {/* Course Main Row: [>] [Course Title] [Folder] */}
                  <div
                    data-active={isCourseTabActive ? "true" : "false"}
                    className="org-nav-btn group flex items-center gap-1 px-1.5 py-1.5 rounded-xl"
                  >
                    <button
                      type="button"
                      onClick={() => toggleExpand(course.id)}
                      title={expanded ? "收起章节" : "展开章节"}
                      className="p-1 rounded-md cursor-pointer shrink-0 opacity-70 hover:opacity-100"
                    >
                      {expanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => onSelectCourse(course.id)}
                      className="flex-1 min-w-0 flex items-center justify-between gap-1.5 py-0.5 text-left text-sm font-medium cursor-pointer"
                    >
                      <span className="truncate">{course.title}</span>
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded shrink-0"
                        style={{
                          background:
                            course.outline_status === "confirmed"
                              ? "var(--org-surface)"
                              : "var(--org-surface-subtle)",
                          color: "var(--org-muted)",
                        }}
                      >
                        {course.outline_status === "confirmed" ? "已规划" : "规划中"}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={(e) => handleOpenCourseFolder(e, course.id)}
                      title="打开课程本地文件夹"
                      className="opacity-0 group-hover:opacity-100 p-1 rounded-md cursor-pointer shrink-0"
                      style={{ color: "var(--org-muted)" }}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Expanded Chapters & Nested Interactive Children */}
                  {expanded && (
                    <div className="pl-4 space-y-0.5 pb-1">
                      {course.chapters.length === 0 ? (
                        <div
                          className="px-3 py-1.5 text-xs"
                          style={{ color: "var(--org-muted)" }}
                        >
                          尚未规划章节
                        </div>
                      ) : (
                        course.chapters.map((ch) => {
                          const tabId = `chapter:${ch.id}`;
                          const active = activePrimaryTabId === tabId;
                          const interactiveItems = ch.interactive_items ?? [];
                          const hasChildren = interactiveItems.length > 0;
                          const chExpanded = Boolean(expandedChapterIds[ch.id]);

                          return (
                            <div key={ch.id} className="space-y-0.5">
                              <div
                                data-active={active ? "true" : "false"}
                                className="org-nav-btn flex items-center gap-0.5 rounded-lg"
                              >
                                {hasChildren ? (
                                  <button
                                    type="button"
                                    onClick={(e) => toggleChapterExpand(e, ch.id)}
                                    title={
                                      chExpanded
                                        ? "收起交互视图"
                                        : `展开 ${interactiveItems.length} 个交互视图`
                                    }
                                    className="p-1 rounded cursor-pointer shrink-0 opacity-70 hover:opacity-100"
                                  >
                                    {chExpanded ? (
                                      <ChevronDown className="w-3 h-3" />
                                    ) : (
                                      <ChevronRight className="w-3 h-3" />
                                    )}
                                  </button>
                                ) : (
                                  <span className="w-5 shrink-0" />
                                )}

                                <button
                                  type="button"
                                  onClick={() =>
                                    openTab({
                                      id: tabId,
                                      kind: "chapter",
                                      title: `${ch.chapter_number}. ${ch.title}`,
                                      courseId: course.id,
                                      chapterId: ch.id,
                                    })
                                  }
                                  className="flex-1 min-w-0 flex items-center gap-2 pr-2 py-1.5 text-xs text-left cursor-pointer"
                                >
                                  <StatusDot status={ch.status} />
                                  <FileText className="w-3.5 h-3.5 shrink-0 opacity-65" />
                                  <span className="truncate">
                                    {ch.chapter_number}. {ch.title}
                                  </span>
                                  {hasChildren && (
                                    <span
                                      className="ml-auto text-[10px] font-mono px-1 rounded shrink-0"
                                      style={{
                                        background: "var(--org-surface-subtle)",
                                        color: "var(--org-muted)",
                                      }}
                                    >
                                      {interactiveItems.length}
                                    </span>
                                  )}
                                </button>
                              </div>

                              {hasChildren && chExpanded && (
                                <div className="pl-6 space-y-0.5">
                                  {interactiveItems.map((item) => {
                                    const htmlTabId = `html:${course.id}:${item.html_filename}`;
                                    const htmlActive = activePrimaryTabId === htmlTabId;
                                    const displayTitle = item.short_title || item.title || "交互演示";
                                    return (
                                      <button
                                        key={item.block_id}
                                        type="button"
                                        data-active={htmlActive ? "true" : "false"}
                                        onClick={() =>
                                          openTab({
                                            id: htmlTabId,
                                            kind: "html-viewer",
                                            title: displayTitle,
                                            courseId: course.id,
                                            chapterId: ch.id,
                                            htmlFilename: item.html_filename,
                                          })
                                        }
                                        title={
                                          item.summary
                                            ? `${displayTitle} — ${item.summary}`
                                            : displayTitle
                                        }
                                        className="org-nav-btn org-nav-muted w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs text-left cursor-pointer"
                                      >
                                        <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                                        <span className="truncate">{displayTitle}</span>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}

                      {/* Only render unattached orphan HTML files not owned by any chapter block */}
                      {(() => {
                        const owned = new Set(
                          course.chapters.flatMap((c) =>
                            (c.interactive_items ?? []).map((it) => it.html_filename)
                          )
                        );
                        const orphans = course.html_files.filter((f) => !owned.has(f));
                        return orphans.map((fname) => {
                          const tabId = `html:${course.id}:${fname}`;
                          const active = activePrimaryTabId === tabId;
                          return (
                            <button
                              key={fname}
                              type="button"
                              data-active={active ? "true" : "false"}
                              onClick={() =>
                                openTab({
                                  id: tabId,
                                  kind: "html-viewer",
                                  title: fname.replace(/\.html$/i, ""),
                                  courseId: course.id,
                                  htmlFilename: fname,
                                })
                              }
                              className="org-nav-btn org-nav-muted w-full flex items-center gap-2 pl-6 pr-2.5 py-1.5 rounded-lg text-xs text-left cursor-pointer"
                            >
                              <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-75" />
                              <span className="truncate text-[11px]">{fname}</span>
                            </button>
                          );
                        });
                      })()}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Bottom Footer: Active Model Quick Switch + Settings Trigger (pixel-locked to collapsed rail) */}
        <div className="p-2.5 border-t shrink-0 flex flex-col gap-1">
          <button
            type="button"
            onClick={() => {
              setActiveSettingsSection("models");
              openTab({ id: "settings", kind: "settings", title: "设置" });
            }}
            title="切换模型"
            className="org-nav-btn org-nav-muted w-full h-10 flex items-center justify-between gap-2 px-3 rounded-xl text-sm font-medium cursor-pointer"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              {activeModelInfo.engine === "cli" ? (
                <TerminalIcon className="w-4 h-4 shrink-0" />
              ) : (
                <Cpu className="w-4 h-4 shrink-0" />
              )}
              <span className="font-mono text-xs truncate">{activeModelInfo.label}</span>
            </span>
            <span
              className="text-[10px] px-1.5 py-0.5 rounded-full shrink-0"
              style={{
                background: "var(--org-accent-soft)",
                color: "var(--org-accent)",
              }}
            >
              {activeModelInfo.modeTag}
            </span>
          </button>

          <button
            type="button"
            onClick={() => openTab({ id: "settings", kind: "settings", title: "设置" })}
            data-active={activePrimaryTabId === "settings" ? "true" : "false"}
            className="org-nav-btn org-nav-muted w-full h-10 flex items-center gap-2.5 px-3 rounded-xl text-sm font-medium cursor-pointer"
          >
            <Settings className="w-4 h-4 shrink-0" />
            <span>设置</span>
          </button>
        </div>
      </div>

      {/* Collapsed Rail Floating Bubble for Active CLI / Model (does NOT expand sidebar) */}
      {collapsed && modelBubblePos && (
        <div
          ref={modelBubbleRef}
          style={{
            position: "fixed",
            left: modelBubblePos.left,
            top: modelBubblePos.top,
            transform: "translateY(-50%)",
            background: "var(--org-surface)",
          }}
          className="z-50 rounded-xl border shadow-xl px-3.5 py-2.5 flex items-center gap-2.5 text-xs whitespace-nowrap"
        >
          {activeModelInfo.engine === "cli" ? (
            <TerminalIcon
              className="w-4 h-4 shrink-0"
              style={{ color: "var(--org-accent)" }}
            />
          ) : (
            <Cpu className="w-4 h-4 shrink-0" style={{ color: "var(--org-accent)" }} />
          )}
          <span className="font-mono font-semibold" style={{ color: "var(--org-fg)" }}>
            {activeModelInfo.label}
          </span>
          <span
            className="text-[11px] px-2 py-0.5 rounded-full font-medium"
            style={{
              background: "var(--org-accent-soft)",
              color: "var(--org-accent)",
            }}
          >
            {activeModelInfo.modeTag}
          </span>
          <button
            type="button"
            onClick={() => {
              setModelBubblePos(null);
              setActiveSettingsSection("models");
              openTab({ id: "settings", kind: "settings", title: "设置" });
            }}
            className="ml-1 px-2 py-0.5 rounded-md border text-[11px] cursor-pointer hover:border-[var(--org-accent)]"
            style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
          >
            切换
          </button>
        </div>
      )}
    </aside>
  );
}
