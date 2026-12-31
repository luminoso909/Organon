import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  Database,
  FileCode2,
  FileText,
  FolderOpen,
  GraduationCap,
  GripVertical,
  Library,
  ListChecks,
  MoreHorizontal,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings,
  Terminal as TerminalIcon,
  User,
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

type SidebarNavId = "library" | "courses" | "kb" | "problems" | "notes" | "private";

interface SidebarNavConfig {
  order: SidebarNavId[];
  hidden: SidebarNavId[];
}

const SIDEBAR_NAV_STORAGE_KEY = "organon.sidebar.navConfig.v1";
const DEFAULT_NAV_ORDER: SidebarNavId[] = [
  "courses",
  "kb",
  "library",
  "problems",
  "notes",
  "private",
];

function normalizeLegacyNavId(id: string): SidebarNavId | null {
  if (id === "welcome") return "courses";
  if (
    id === "library" ||
    id === "courses" ||
    id === "kb" ||
    id === "problems" ||
    id === "notes" ||
    id === "private"
  ) {
    return id;
  }
  return null;
}

function loadSidebarNavConfig(): SidebarNavConfig {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_NAV_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SidebarNavConfig>;
      const seen = new Set<SidebarNavId>();
      const order: SidebarNavId[] = [];
      if (Array.isArray(parsed.order)) {
        for (const rawId of parsed.order) {
          const id = typeof rawId === "string" ? normalizeLegacyNavId(rawId) : null;
          if (id && !seen.has(id)) {
            seen.add(id);
            order.push(id);
          }
        }
      }
      for (const id of DEFAULT_NAV_ORDER) {
        if (!seen.has(id)) order.push(id);
      }
      const hiddenSet = new Set<SidebarNavId>();
      if (Array.isArray(parsed.hidden)) {
        for (const rawId of parsed.hidden) {
          const id = typeof rawId === "string" ? normalizeLegacyNavId(rawId) : null;
          if (id) hiddenSet.add(id);
        }
      }
      return { order, hidden: Array.from(hiddenSet) };
    }
  } catch {
    // Ignore storage read errors
  }
  return { order: [...DEFAULT_NAV_ORDER], hidden: [] };
}

function saveSidebarNavConfig(cfg: SidebarNavConfig): void {
  try {
    window.localStorage.setItem(SIDEBAR_NAV_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore storage write errors
  }
}

function StatusDot({ status }: { status: ChapterStatus }) {
  const color =
    status === "ready" || status === "generating"
      ? "var(--org-accent)"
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
  const chapterJobsById = useCourseStore((s) => s.chapterJobsById);
  const blockRegenChapters = useCourseStore((s) => s.blockRegenChapters);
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

  const [navConfig, setNavConfig] = useState<SidebarNavConfig>(() => loadSidebarNavConfig());
  const [morePopover, setMorePopover] = useState<{
    mode: "menu" | "edit";
    top: number;
    left: number;
  } | null>(null);
  const [draggingNavId, setDraggingNavId] = useState<SidebarNavId | null>(null);
  const navEditRowRefs = useRef<Partial<Record<SidebarNavId, HTMLDivElement | null>>>({});
  const suppressNavToggleClickRef = useRef(false);
  const morePopoverRef = useRef<HTMLDivElement | null>(null);
  const moreBtnExpandedRef = useRef<HTMLButtonElement | null>(null);
  const moreBtnCollapsedRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    saveSidebarNavConfig(navConfig);
  }, [navConfig]);

  useEffect(() => {
    if (!morePopover) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        (morePopoverRef.current && target && morePopoverRef.current.contains(target)) ||
        (moreBtnExpandedRef.current && target && moreBtnExpandedRef.current.contains(target)) ||
        (moreBtnCollapsedRef.current && target && moreBtnCollapsedRef.current.contains(target))
      ) {
        return;
      }
      setMorePopover(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMorePopover(null);
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [morePopover]);

  const navMetaMap: Record<
    SidebarNavId,
    { label: string; icon: typeof Library; onClick: () => void }
  > = useMemo(
    () => ({
      library: {
        label: "资料库",
        icon: Library,
        onClick: () => openTab({ id: "library", kind: "library", title: "资料库" }),
      },
      courses: {
        label: "课程",
        icon: GraduationCap,
        onClick: () => openTab({ id: "courses", kind: "courses", title: "课程" }),
      },
      kb: {
        label: "知识库",
        icon: Database,
        onClick: () => openTab({ id: "kb", kind: "kb", title: "知识库" }),
      },
      problems: {
        label: "练习题库",
        icon: ListChecks,
        onClick: () => openTab({ id: "problems", kind: "problems", title: "练习题库" }),
      },
      notes: {
        label: "笔记",
        icon: NotebookPen,
        onClick: () => openTab({ id: "notes", kind: "notes", title: "笔记" }),
      },
      private: {
        label: "个人",
        icon: User,
        onClick: () => openTab({ id: "private", kind: "private", title: "个人" }),
      },
    }),
    [openTab]
  );

  const visibleNavIds = useMemo(
    () => navConfig.order.filter((id) => !navConfig.hidden.includes(id)),
    [navConfig]
  );
  const hiddenNavIds = useMemo(
    () => navConfig.order.filter((id) => navConfig.hidden.includes(id)),
    [navConfig]
  );

  const toggleNavVisibility = (id: SidebarNavId) => {
    setNavConfig((prev) => {
      const isHidden = prev.hidden.includes(id);
      return {
        ...prev,
        hidden: isHidden ? prev.hidden.filter((x) => x !== id) : [...prev.hidden, id],
      };
    });
  };

  const startNavPointerDrag = (
    e: React.PointerEvent,
    id: SidebarNavId,
    immediate = false
  ) => {
    if (e.button !== 0) return;
    if (immediate) {
      e.preventDefault();
      e.stopPropagation();
    }
    const startY = e.clientY;
    let active = immediate;
    if (active) {
      setDraggingNavId(id);
    }

    const onPointerMove = (ev: PointerEvent) => {
      const clientY = ev.clientY;
      if (!active) {
        if (Math.abs(clientY - startY) < 4) return;
        active = true;
        suppressNavToggleClickRef.current = true;
        setDraggingNavId(id);
      }
      setNavConfig((prev) => {
        const curIdx = prev.order.indexOf(id);
        if (curIdx === -1) return prev;
        let targetIdx = 0;
        for (const otherId of prev.order) {
          if (otherId === id) continue;
          const el = navEditRowRefs.current[otherId];
          if (!el) continue;
          const rect = el.getBoundingClientRect();
          const midY = rect.top + rect.height / 2;
          if (clientY > midY) {
            targetIdx += 1;
          }
        }
        if (targetIdx === curIdx) return prev;
        const nextOrder = prev.order.filter((x) => x !== id);
        nextOrder.splice(targetIdx, 0, id);
        return { ...prev, order: nextOrder };
      });
    };

    const onPointerUp = () => {
      if (active) {
        setDraggingNavId(null);
        window.setTimeout(() => {
          suppressNavToggleClickRef.current = false;
        }, 0);
      }
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  };

  const handleToggleMorePopover = (triggerEl: HTMLButtonElement | null) => {
    if (morePopover) {
      setMorePopover(null);
      return;
    }
    const rect = triggerEl?.getBoundingClientRect();
    if (!rect) return;
    setMorePopover({
      mode: "menu",
      top: Math.min(rect.bottom + 6, window.innerHeight - 280),
      left: collapsed ? rect.right + 10 : Math.max(10, rect.left),
    });
  };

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
      {/* 1. Collapsed Slim Vertical Icon Rail (scales with root font-size via 3.5rem parent) */}
      <div
        aria-hidden={!collapsed}
        className="absolute inset-0 w-full flex flex-col items-center transition-opacity duration-200"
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
            className="org-nav-btn org-nav-muted w-10 h-9 rounded-xl flex items-center justify-center cursor-pointer"
          >
            <PanelLeftOpen className="w-5 h-5" />
          </button>
        </div>

        {/* Upper Vertical Navigation Icons */}
        <div className="flex-1 w-full py-2 flex flex-col items-center gap-1.5">
          {visibleNavIds.map((id) => {
            const meta = navMetaMap[id];
            const Icon = meta.icon;
            return (
              <button
                key={id}
                type="button"
                onClick={meta.onClick}
                data-active={activePrimaryTabId === id ? "true" : "false"}
                title={meta.label}
                className="org-nav-btn w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer"
              >
                <Icon className="w-5 h-5" />
              </button>
            );
          })}

          <button
            ref={moreBtnCollapsedRef}
            type="button"
            onClick={() => handleToggleMorePopover(moreBtnCollapsedRef.current)}
            data-active={morePopover ? "true" : "false"}
            title="更多 / 编辑侧栏"
            className="org-nav-btn org-nav-muted w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer"
          >
            <MoreHorizontal className="w-5 h-5" />
          </button>
        </div>

        {/* Bottom: Active CLI / Model Icon (above Settings) + Settings Icon */}
        <div className="w-full py-2 border-t flex flex-col items-center gap-1.5 shrink-0">
          <button
            ref={railModelBtnRef}
            type="button"
            onClick={handleToggleCollapsedModelBubble}
            data-active={modelBubblePos ? "true" : "false"}
            title={activeModelInfo.label}
            className="org-nav-btn org-nav-muted w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer"
          >
            {activeModelInfo.engine === "cli" ? (
              <TerminalIcon className="w-5 h-5" />
            ) : (
              <Cpu className="w-5 h-5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => openTab({ id: "settings", kind: "settings", title: "设置" })}
            data-active={activePrimaryTabId === "settings" ? "true" : "false"}
            title="设置"
            className="org-nav-btn org-nav-muted w-10 h-10 rounded-xl flex items-center justify-center cursor-pointer"
          >
            <Settings className="w-5 h-5" />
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
            className="flex items-center gap-2 px-1.5 py-0.5 cursor-pointer select-none min-w-0 bg-transparent border-0 focus:outline-none"
            style={{ color: "var(--org-fg)" }}
          >
            <svg
              viewBox="210 230 604 560"
              fill="none"
              aria-hidden="true"
              className="w-[17px] h-[17px] shrink-0"
            >
              <path
                fill="currentColor"
                d="M256 740.323 A9 9 0 0 1 247 731.323 L247 686.323 A9 9 0 0 1 256 677.323 L328.327 677.323 A246 246 0 1 1 695.673 677.323 L768 677.323 A9 9 0 0 1 777 686.323 L777 731.323 A9 9 0 0 1 768 740.323 L609.5 740.323 A9 9 0 0 1 600.5 731.323 L600.5 679.616 A12 12 0 0 1 606.284 669.351 A182 182 0 1 0 417.716 669.351 A12 12 0 0 1 423.5 679.616 L423.5 731.323 A9 9 0 0 1 414.5 740.323 Z"
              />
              <rect x="473.5" y="663.323" width="77" height="77" rx="11" fill="#275FEC" />
            </svg>
            <span
              className="font-black text-[18px] tracking-[0.045em] leading-[1.35] whitespace-nowrap"
              style={{
                fontFamily:
                  '"Arial Rounded MT Bold", "SF Pro Rounded", ui-rounded, "Hiragino Maru Gothic ProN", "Nunito", system-ui, sans-serif',
              }}
            >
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

        {/* Top Navigation (Customizable order & visibility + More menu; pixel-locked to collapsed rail) */}
        <div className="px-2 py-1.5 flex flex-col gap-0.5 border-b shrink-0">
          {visibleNavIds.map((id) => {
            const meta = navMetaMap[id];
            const Icon = meta.icon;
            return (
              <button
                key={id}
                type="button"
                onClick={meta.onClick}
                data-active={activePrimaryTabId === id ? "true" : "false"}
                className="org-nav-btn w-full h-8 flex items-center gap-2.5 px-2.5 rounded-lg text-sm font-medium cursor-pointer focus:outline-none"
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{meta.label}</span>
              </button>
            );
          })}

          <button
            ref={moreBtnExpandedRef}
            type="button"
            onClick={() => handleToggleMorePopover(moreBtnExpandedRef.current)}
            data-active={morePopover ? "true" : "false"}
            className="org-nav-btn org-nav-muted w-full h-8 flex items-center gap-2.5 px-2.5 rounded-lg text-sm font-medium cursor-pointer focus:outline-none"
          >
            <MoreHorizontal className="w-4 h-4 shrink-0" />
            <span>更多</span>
          </button>
        </div>

        {/* Course Workspace Header + Compact "+ 新建课程" Button */}
        <div className="px-2.5 pt-2 pb-1.5 space-y-1.5 shrink-0">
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
            className="org-create-course-btn w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-medium cursor-pointer"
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
        <div className="flex-1 min-h-0 overflow-y-auto px-2 py-0.5 space-y-0.5">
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
                    className="org-nav-btn group flex items-center gap-1 px-1.5 py-1 rounded-lg"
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
                      className="p-1 rounded-md cursor-pointer shrink-0 opacity-65 hover:opacity-100 transition-opacity"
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
                                  <StatusDot
                                    status={
                                      chapterJobsById[ch.id]?.status === "running" ||
                                      Boolean(blockRegenChapters[ch.id])
                                        ? "generating"
                                        : ch.status
                                    }
                                  />
                                  <FileText className="w-3.5 h-3.5 shrink-0 opacity-65" />
                                  <span className="truncate">
                                    {ch.chapter_number}. {ch.title}
                                  </span>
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
        <div className="px-2 py-1.5 border-t shrink-0 flex flex-col gap-0.5">
          <button
            type="button"
            onClick={() => {
              setActiveSettingsSection("models");
              openTab({ id: "settings", kind: "settings", title: "设置" });
            }}
            title="切换模型"
            className="org-nav-btn org-nav-muted w-full h-8 flex items-center justify-between gap-2 px-2.5 rounded-lg text-sm font-medium cursor-pointer"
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
            className="org-nav-btn org-nav-muted w-full h-8 flex items-center gap-2.5 px-2.5 rounded-lg text-sm font-medium cursor-pointer"
          >
            <Settings className="w-4 h-4 shrink-0" />
            <span>设置</span>
          </button>
        </div>
      </div>

      {/* More / Customize Sidebar Floating Popover */}
      {morePopover && (
        <div
          ref={morePopoverRef}
          style={{
            position: "fixed",
            top: morePopover.top,
            left: morePopover.left,
            background: "var(--org-surface)",
          }}
          className="z-50 w-56 rounded-2xl border shadow-xl overflow-hidden text-sm"
        >
          {morePopover.mode === "menu" ? (
            <div className="py-1.5">
              {hiddenNavIds.map((id) => {
                const meta = navMetaMap[id];
                const Icon = meta.icon;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      meta.onClick();
                      setMorePopover(null);
                    }}
                    className="w-full px-3.5 py-2 flex items-center gap-2.5 text-left hover:bg-[var(--org-hover)] cursor-pointer transition-colors"
                  >
                    <Icon className="w-4 h-4 shrink-0 opacity-80" />
                    <span>{meta.label}</span>
                  </button>
                );
              })}
              {hiddenNavIds.length > 0 && (
                <div className="my-1 border-t" style={{ borderColor: "var(--org-border)" }} />
              )}
              <button
                type="button"
                onClick={() => setMorePopover((prev) => (prev ? { ...prev, mode: "edit" } : null))}
                className="w-full px-3.5 py-2 text-left hover:bg-[var(--org-hover)] cursor-pointer transition-colors"
              >
                编辑侧栏...
              </button>
            </div>
          ) : (
            <div className="p-3 space-y-2">
              <div className="flex items-center justify-between px-1 pb-1">
                <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
                  自定义侧边栏
                </span>
                <button
                  type="button"
                  onClick={() => setMorePopover(null)}
                  className="px-2.5 py-0.5 rounded-lg text-xs font-semibold cursor-pointer"
                  style={{
                    background: "var(--org-accent-soft)",
                    color: "var(--org-accent)",
                  }}
                >
                  完成
                </button>
              </div>
              <div className="space-y-0.5">
                {navConfig.order.map((id) => {
                  const meta = navMetaMap[id];
                  const Icon = meta.icon;
                  const visible = !navConfig.hidden.includes(id);
                  const isDragging = draggingNavId === id;
                  return (
                    <div
                      key={id}
                      ref={(el) => {
                        navEditRowRefs.current[id] = el;
                      }}
                      onPointerDown={(e) => startNavPointerDrag(e, id, false)}
                      className="flex items-center justify-between gap-2 px-1.5 py-1.5 rounded-xl hover:bg-[var(--org-hover)] transition-colors select-none touch-none"
                      style={{
                        background: isDragging ? "var(--org-accent-soft)" : undefined,
                        boxShadow: isDragging ? "0 2px 10px rgba(0, 0, 0, 0.12)" : undefined,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (suppressNavToggleClickRef.current) return;
                          toggleNavVisibility(id);
                        }}
                        className="flex items-center gap-2.5 flex-1 min-w-0 text-left cursor-pointer"
                      >
                        <span
                          className="w-4 h-4 rounded-full flex items-center justify-center border shrink-0 transition-colors"
                          style={{
                            background: visible ? "var(--org-accent)" : "transparent",
                            borderColor: visible ? "var(--org-accent)" : "var(--org-border-strong)",
                            color: "var(--org-accent-fg)",
                          }}
                        >
                          {visible && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                        </span>
                        <Icon className="w-4 h-4 shrink-0 opacity-80" />
                        <span className="truncate text-sm">{meta.label}</span>
                      </button>
                      <button
                        type="button"
                        onPointerDown={(e) => startNavPointerDrag(e, id, true)}
                        title="按住拖动排序"
                        className="cursor-grab active:cursor-grabbing p-1 rounded-md opacity-55 hover:opacity-100 shrink-0 touch-none"
                      >
                        <GripVertical className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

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
