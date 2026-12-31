import { useEffect, useRef, useState } from "react";
import { RightDock } from "@/components/layout/RightDock";
import { TabPane } from "@/components/tabs/TabPane";
import {
  countLeaves,
  useWorkspaceStore,
  type LayoutNode,
  type WorkbenchTab,
} from "@/stores/workspaceStore";

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

const LEFT_RAIL_WIDTH = "3.5rem";

interface ResizeHandleProps {
  orientation: "vertical" | "horizontal";
  title?: string;
  onDragStart: (e: React.PointerEvent<HTMLDivElement>) => void;
  active: boolean;
  align?: "center" | "right";
}

function ResizeHandle({
  orientation,
  title,
  onDragStart,
  active,
  align = "center",
}: ResizeHandleProps) {
  const isVerticalBar = orientation === "vertical";
  const verticalHitbox =
    align === "right"
      ? "group absolute inset-y-0 left-0 w-[6px] cursor-col-resize flex justify-start touch-none"
      : "group absolute inset-y-0 -left-1.5 w-3 cursor-col-resize flex justify-center touch-none";
  return (
    <div
      onPointerDown={onDragStart}
      title={title ?? "拖动调整尺寸"}
      className={
        isVerticalBar
          ? "relative w-0 shrink-0 z-20 select-none"
          : "relative h-0 shrink-0 z-20 select-none"
      }
    >
      <div
        className={
          isVerticalBar
            ? verticalHitbox
            : "group absolute inset-x-0 -top-1.5 h-3 cursor-row-resize flex items-center touch-none"
        }
      >
        <div
          className={
            isVerticalBar
              ? "h-full transition-all duration-100"
              : "w-full transition-all duration-100"
          }
          style={{
            width: isVerticalBar ? (active ? 3 : 1) : undefined,
            height: !isVerticalBar ? (active ? 3 : 1) : undefined,
            background: active ? "var(--org-accent)" : "var(--org-border)",
          }}
        />
        {!active && (
          <div
            className={
              isVerticalBar
                ? "pointer-events-none absolute inset-y-0 left-0 w-[3px] opacity-0 group-hover:opacity-75 transition-opacity"
                : "pointer-events-none absolute inset-x-0 h-[3px] opacity-0 group-hover:opacity-75 transition-opacity"
            }
            style={{ background: "var(--org-accent)" }}
          />
        )}
      </div>
    </div>
  );
}

interface SplitTreeProps {
  node: LayoutNode;
  totalLeaves: number;
  isTopRight: boolean;
  renderTabContent: (tab: WorkbenchTab) => React.ReactNode;
}

function SplitTree({ node, totalLeaves, isTopRight, renderTabContent }: SplitTreeProps) {
  const setSplitRatio = useWorkspaceStore((s) => s.setSplitRatio);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const firstRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  if (node.type === "leaf") {
    return (
      <TabPane
        node={node}
        canClosePane={totalLeaves > 1}
        isTopRight={isTopRight}
        renderTabContent={renderTabContent}
      />
    );
  }

  const isHorizontal = node.direction === "horizontal";

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const container = containerRef.current;
    const firstEl = firstRef.current;
    if (!container || !firstEl) return;

    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);

    const rect = container.getBoundingClientRect();
    let latestRatio = node.ratio;
    let rafId = 0;
    let finished = false;

    setDragging(true);
    document.body.classList.add(isHorizontal ? "org-resizing-col" : "org-resizing-row");

    const applyDom = () => {
      rafId = 0;
      firstEl.style.flexBasis = `${latestRatio * 100}%`;
    };

    const onMove = (ev: PointerEvent) => {
      const next = isHorizontal
        ? rect.width > 0
          ? (ev.clientX - rect.left) / rect.width
          : latestRatio
        : rect.height > 0
        ? (ev.clientY - rect.top) / rect.height
        : latestRatio;
      latestRatio = clamp(next, 0.15, 0.85);
      if (!rafId) rafId = window.requestAnimationFrame(applyDom);
    };

    const finish = () => {
      if (finished) return;
      finished = true;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      try {
        if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      firstEl.style.flexBasis = `${latestRatio * 100}%`;
      document.body.classList.remove("org-resizing-col", "org-resizing-row");
      setDragging(false);
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", finish);
      target.removeEventListener("pointercancel", finish);
      target.removeEventListener("lostpointercapture", finish);
      setSplitRatio(node.id, latestRatio);
    };

    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", finish);
    target.addEventListener("pointercancel", finish);
    target.addEventListener("lostpointercapture", finish);
  };

  return (
    <div
      ref={containerRef}
      className={`h-full w-full flex min-w-0 min-h-0 overflow-hidden ${
        isHorizontal ? "flex-row" : "flex-col"
      }`}
    >
      <div
        ref={firstRef}
        style={{
          flexBasis: `${node.ratio * 100}%`,
          flexGrow: 0,
          flexShrink: 0,
        }}
        className="min-w-0 min-h-0 overflow-hidden"
      >
        <SplitTree
          node={node.first}
          totalLeaves={totalLeaves}
          isTopRight={isHorizontal ? false : isTopRight}
          renderTabContent={renderTabContent}
        />
      </div>

      <ResizeHandle
        orientation={isHorizontal ? "vertical" : "horizontal"}
        align={isHorizontal ? "right" : "center"}
        title="拖动调整分栏比例"
        onDragStart={handlePointerDown}
        active={dragging}
      />

      <div className="flex-1 min-w-0 min-h-0 overflow-hidden">
        <SplitTree
          node={node.second}
          totalLeaves={totalLeaves}
          isTopRight={isHorizontal ? isTopRight : false}
          renderTabContent={renderTabContent}
        />
      </div>
    </div>
  );
}

interface WorkbenchLayoutProps {
  sidebar: React.ReactNode;
  renderTabContent: (tab: WorkbenchTab) => React.ReactNode;
  chatPanel: React.ReactNode;
  terminalPanel: React.ReactNode;
  annotationsPanel: React.ReactNode;
  questionIdeaPanel: React.ReactNode;
  questionAnswerPanel: React.ReactNode;
  questionInteractivePanel: React.ReactNode;
  mainOverlay?: React.ReactNode;
  floatingOverlay?: React.ReactNode;
}

export function WorkbenchLayout({
  sidebar,
  renderTabContent,
  chatPanel,
  terminalPanel,
  annotationsPanel,
  questionIdeaPanel,
  questionAnswerPanel,
  questionInteractivePanel,
  mainOverlay,
  floatingOverlay,
}: WorkbenchLayoutProps) {
  const leftWidth = useWorkspaceStore((s) => s.leftWidth);
  const rightWidth = useWorkspaceStore((s) => s.rightWidth);
  const leftCollapsed = useWorkspaceStore((s) => s.leftCollapsed);
  const rightCollapsed = useWorkspaceStore((s) => s.rightCollapsed);
  const layoutRoot = useWorkspaceStore((s) => s.layoutRoot);
  const draggingTab = useWorkspaceStore((s) => s.draggingTab);
  const setLeftWidth = useWorkspaceStore((s) => s.setLeftWidth);
  const setRightWidth = useWorkspaceStore((s) => s.setRightWidth);
  const setDraggingTab = useWorkspaceStore((s) => s.setDraggingTab);

  const leftColRef = useRef<HTMLDivElement | null>(null);
  const rightColRef = useRef<HTMLElement | null>(null);
  const rightInnerRef = useRef<HTMLDivElement | null>(null);

  const [activeDrag, setActiveDrag] = useState<"left" | "right" | null>(null);

  useEffect(() => {
    if (!draggingTab) return;
    const clear = () => setDraggingTab(null);
    window.addEventListener("dragend", clear);
    return () => window.removeEventListener("dragend", clear);
  }, [draggingTab, setDraggingTab]);

  const totalLeaves = countLeaves(layoutRoot);

  const startResizeLeft = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || leftCollapsed) return;
    e.preventDefault();
    const el = leftColRef.current;
    if (!el) return;

    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = leftWidth;
    let latestW = startW;
    let rafId = 0;
    let finished = false;

    setActiveDrag("left");
    document.body.classList.add("org-resizing-col");

    const applyDom = () => {
      rafId = 0;
      el.style.width = `${latestW}px`;
    };

    const onMove = (ev: PointerEvent) => {
      latestW = clamp(Math.round(startW + (ev.clientX - startX)), 200, 420);
      if (!rafId) rafId = window.requestAnimationFrame(applyDom);
    };

    const finish = () => {
      if (finished) return;
      finished = true;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      try {
        if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      el.style.width = `${latestW}px`;
      document.body.classList.remove("org-resizing-col");
      setActiveDrag(null);
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", finish);
      target.removeEventListener("pointercancel", finish);
      target.removeEventListener("lostpointercapture", finish);
      setLeftWidth(latestW);
    };

    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", finish);
    target.addEventListener("pointercancel", finish);
    target.addEventListener("lostpointercapture", finish);
  };

  const startResizeRight = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || rightCollapsed) return;
    e.preventDefault();
    const el = rightColRef.current;
    const inner = rightInnerRef.current;
    if (!el || !inner) return;

    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = rightWidth;
    let latestW = startW;
    let rafId = 0;
    let finished = false;

    setActiveDrag("right");
    document.body.classList.add("org-resizing-col");

    const applyDom = () => {
      rafId = 0;
      el.style.width = `${latestW}px`;
      inner.style.width = `${latestW}px`;
    };

    const onMove = (ev: PointerEvent) => {
      const maxW = Math.min(720, Math.max(360, Math.floor(window.innerWidth * 0.55)));
      latestW = clamp(Math.round(startW - (ev.clientX - startX)), 260, maxW);
      if (!rafId) rafId = window.requestAnimationFrame(applyDom);
    };

    const finish = () => {
      if (finished) return;
      finished = true;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      try {
        if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      el.style.width = `${latestW}px`;
      inner.style.width = `${latestW}px`;
      document.body.classList.remove("org-resizing-col");
      setActiveDrag(null);
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", finish);
      target.removeEventListener("pointercancel", finish);
      target.removeEventListener("lostpointercapture", finish);
      setRightWidth(latestW);
    };

    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", finish);
    target.addEventListener("pointercancel", finish);
    target.addEventListener("lostpointercapture", finish);
  };

  const leftTransition =
    activeDrag !== null ? "none" : "width 240ms cubic-bezier(0.22, 1, 0.36, 1)";
  const rightTransition =
    activeDrag !== null
      ? "none"
      : "width 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease";

  return (
    <div className="h-screen w-screen flex overflow-hidden relative">
      {/* Left Sidebar (Glides smoothly between Expanded Sidebar and 3.5rem Vertical Icon Rail) */}
      <div
        ref={leftColRef}
        style={{
          width: leftCollapsed ? LEFT_RAIL_WIDTH : leftWidth,
          transition: leftTransition,
        }}
        className="h-full shrink-0 overflow-hidden"
      >
        {sidebar}
      </div>

      {!leftCollapsed && (
        <ResizeHandle
          orientation="vertical"
          title="拖动调整左侧栏宽度"
          onDragStart={startResizeLeft}
          active={activeDrag === "left"}
        />
      )}

      {/* Center Main Panel (Arbitrary Recursive VSCode-style Split Tree) */}
      <main className="flex-1 min-w-0 h-full flex overflow-hidden relative">
        <SplitTree
          node={layoutRoot}
          totalLeaves={totalLeaves}
          isTopRight={true}
          renderTabContent={renderTabContent}
        />
        {mainOverlay}
      </main>

      {!rightCollapsed && (
        <ResizeHandle
          orientation="vertical"
          align="right"
          title="拖动调整右侧栏宽度"
          onDragStart={startResizeRight}
          active={activeDrag === "right"}
        />
      )}

      {/* Right Dock (ALWAYS MOUNTED — smoothly collapses to width 0 while keeping PTY alive!) */}
      <section
        ref={rightColRef}
        style={{
          width: rightCollapsed ? 0 : rightWidth,
          opacity: rightCollapsed ? 0 : 1,
          transition: rightTransition,
          pointerEvents: rightCollapsed ? "none" : "auto",
          background: "var(--org-surface)",
        }}
        className="h-full shrink-0 overflow-hidden"
      >
        <div ref={rightInnerRef} style={{ width: rightWidth }} className="h-full">
          <RightDock
            chatPanel={chatPanel}
            terminalPanel={terminalPanel}
            annotationsPanel={annotationsPanel}
            questionIdeaPanel={questionIdeaPanel}
            questionAnswerPanel={questionAnswerPanel}
            questionInteractivePanel={questionInteractivePanel}
          />
        </div>
      </section>

      {floatingOverlay}
    </div>
  );
}
