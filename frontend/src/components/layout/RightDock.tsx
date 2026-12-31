import { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  FileCode2,
  Lightbulb,
  MessageSquare,
  NotebookPen,
  PanelRightClose,
  Terminal as TerminalIcon,
  X,
} from "lucide-react";
import {
  useWorkspaceStore,
  type RightDockPanelId,
  type RightDockSlot,
} from "@/stores/workspaceStore";

export const DOCK_DRAG_MIME = "application/x-organon-dock";

const PANEL_META: Record<
  RightDockPanelId,
  { label: string; closable: boolean; Icon: typeof MessageSquare }
> = {
  chat: { label: "Chat", closable: false, Icon: MessageSquare },
  terminal: { label: "Terminal", closable: false, Icon: TerminalIcon },
  annotations: { label: "批注", closable: false, Icon: NotebookPen },
  "question-idea": { label: "题目想法", closable: true, Icon: Lightbulb },
  "question-answer": { label: "题目答案", closable: true, Icon: CheckCircle2 },
  "question-interactive": { label: "作答区", closable: true, Icon: FileCode2 },
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

interface RightDockProps {
  chatPanel: React.ReactNode;
  terminalPanel: React.ReactNode;
  annotationsPanel: React.ReactNode;
  questionIdeaPanel: React.ReactNode;
  questionAnswerPanel: React.ReactNode;
  questionInteractivePanel: React.ReactNode;
}

/**
 * Composable Right Sidebar Dock:
 * - Chat, Terminal, and optionally docked Question Idea / Answer panels can be freely
 *   dragged into a single shared horizontal tab bar (for "Chat only" / "Terminal only")
 *   OR split top/bottom in any order.
 * - Uses CSS flex `order` + `visibility` so Chat & Terminal NEVER unmount when switching
 *   tabs, reordering top/bottom, or collapsing the sidebar (keeping PTY processes 100% alive!).
 */
export function RightDock({
  chatPanel,
  terminalPanel,
  annotationsPanel,
  questionIdeaPanel,
  questionAnswerPanel,
  questionInteractivePanel,
}: RightDockProps) {
  const rightDockTop = useWorkspaceStore((s) => s.rightDockTop);
  const rightDockTopActive = useWorkspaceStore((s) => s.rightDockTopActive);
  const rightDockBottom = useWorkspaceStore((s) => s.rightDockBottom);
  const rightDockBottomActive = useWorkspaceStore((s) => s.rightDockBottomActive);
  const rightSplitRatio = useWorkspaceStore((s) => s.rightSplitRatio);
  const draggingDockPanel = useWorkspaceStore((s) => s.draggingDockPanel);
  const terminalBusy = useWorkspaceStore((s) => s.terminalBusy);
  const terminalProcess = useWorkspaceStore((s) => s.terminalProcess);
  const toggleRight = useWorkspaceStore((s) => s.toggleRight);

  const setRightDockActive = useWorkspaceStore((s) => s.setRightDockActive);
  const moveRightDockPanel = useWorkspaceStore((s) => s.moveRightDockPanel);
  const removeRightDockPanel = useWorkspaceStore((s) => s.removeRightDockPanel);
  const setDraggingDockPanel = useWorkspaceStore((s) => s.setDraggingDockPanel);
  const setRightSplitRatio = useWorkspaceStore((s) => s.setRightSplitRatio);

  const dockRef = useRef<HTMLDivElement | null>(null);
  const topPanelBoxRef = useRef<HTMLDivElement | null>(null);
  const bottomPanelBoxRef = useRef<HTMLDivElement | null>(null);

  const [draggingDivider, setDraggingDivider] = useState(false);
  const [hoverZone, setHoverZone] = useState<
    | { kind: "bar"; slot: RightDockSlot }
    | { kind: "split"; slot: RightDockSlot }
    | null
  >(null);

  useEffect(() => {
    if (!draggingDockPanel) return;
    const clear = () => {
      setDraggingDockPanel(null);
      setHoverZone(null);
    };
    window.addEventListener("dragend", clear);
    return () => window.removeEventListener("dragend", clear);
  }, [draggingDockPanel, setDraggingDockPanel]);

  const hasBottom = rightDockBottom.length > 0;

  const resolveDraggedPanel = (e: React.DragEvent): RightDockPanelId | null => {
    if (draggingDockPanel) return draggingDockPanel;
    try {
      const raw = e.dataTransfer.getData(DOCK_DRAG_MIME);
      if (
        raw === "chat" ||
        raw === "terminal" ||
        raw === "annotations" ||
        raw === "question-idea" ||
        raw === "question-answer" ||
        raw === "question-interactive"
      ) {
        return raw;
      }
    } catch {
      // Ignore
    }
    return null;
  };

  const handleTabDragStart = (e: React.DragEvent, panelId: RightDockPanelId) => {
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData(DOCK_DRAG_MIME, panelId);
      e.dataTransfer.setData("text/plain", panelId);
    } catch {
      // Ignore
    }
    setDraggingDockPanel(panelId);
  };

  const handleBarDragOver = (e: React.DragEvent, slot: RightDockSlot) => {
    if (!draggingDockPanel) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    setHoverZone({ kind: "bar", slot });
  };

  const handleBarDrop = (e: React.DragEvent, slot: RightDockSlot, insertIdx?: number) => {
    const pid = resolveDraggedPanel(e);
    if (!pid) return;
    e.preventDefault();
    e.stopPropagation();
    moveRightDockPanel(pid, slot, insertIdx);
    setHoverZone(null);
    setDraggingDockPanel(null);
  };

  const handleDockBodyDragOver = (e: React.DragEvent) => {
    if (!draggingDockPanel) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = dockRef.current?.getBoundingClientRect();
    if (!rect || rect.height <= 0) return;
    const ry = (e.clientY - rect.top) / rect.height;
    if (ry < 0.34) {
      setHoverZone({ kind: "split", slot: "top" });
    } else if (ry > 0.66) {
      setHoverZone({ kind: "split", slot: "bottom" });
    } else {
      setHoverZone({ kind: "bar", slot: "top" });
    }
  };

  const handleDockBodyDrop = (e: React.DragEvent) => {
    const pid = resolveDraggedPanel(e);
    if (!pid) return;
    e.preventDefault();
    e.stopPropagation();
    const targetSlot: RightDockSlot =
      hoverZone?.slot ??
      (() => {
        const rect = dockRef.current?.getBoundingClientRect();
        if (!rect || rect.height <= 0) return "top";
        return (e.clientY - rect.top) / rect.height > 0.5 ? "bottom" : "top";
      })();

    // If dragging the only panel from bottom to bottom, or top to top, keep clean
    moveRightDockPanel(pid, targetSlot);
    setHoverZone(null);
    setDraggingDockPanel(null);
  };

  const startResizeSplit = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !hasBottom) return;
    e.preventDefault();
    const container = dockRef.current;
    if (!container) return;

    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const rect = container.getBoundingClientRect();
    let latest = rightSplitRatio;
    let rafId = 0;
    let finished = false;

    setDraggingDivider(true);
    document.body.classList.add("org-resizing-row");

    const applyDom = () => {
      rafId = 0;
      if (topPanelBoxRef.current) topPanelBoxRef.current.style.flexGrow = String(latest);
      if (bottomPanelBoxRef.current)
        bottomPanelBoxRef.current.style.flexGrow = String(1 - latest);
    };

    const onMove = (ev: PointerEvent) => {
      const usableH = Math.max(120, rect.height - 80);
      const y = ev.clientY - rect.top - 40;
      latest = clamp(y / usableH, 0.2, 0.8);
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
      document.body.classList.remove("org-resizing-row");
      setDraggingDivider(false);
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", finish);
      target.removeEventListener("pointercancel", finish);
      target.removeEventListener("lostpointercapture", finish);
      setRightSplitRatio(latest);
    };

    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", finish);
    target.addEventListener("pointercancel", finish);
    target.addEventListener("lostpointercapture", finish);
  };

  const renderSlotHeader = (
    slot: RightDockSlot,
    panels: RightDockPanelId[],
    activePanel: RightDockPanelId | null,
    order: number
  ) => {
    const isDropTarget = hoverZone?.kind === "bar" && hoverZone.slot === slot;
    const isTopSlot = slot === "top";
    return (
      <div
        style={{
          order,
          background: isDropTarget ? "var(--org-accent-soft)" : "var(--org-bg)",
        }}
        onDragOver={(e) => handleBarDragOver(e, slot)}
        onDrop={(e) => handleBarDrop(e, slot)}
        className={`${
          isTopSlot ? "h-11" : "h-10"
        } px-2 border-b flex items-center justify-between gap-1 shrink-0 select-none transition-colors`}
      >
        {/* Obsidian-style compact icon-only draggable panel tabs */}
        <div className="org-no-scrollbar flex items-center gap-1.5 overflow-x-auto min-w-0 py-0.5">
          {panels.map((pid, idx) => {
            const meta = PANEL_META[pid];
            const Icon = meta.Icon;
            const active = pid === activePanel;
            const isDragged = draggingDockPanel === pid;
            const busyHint =
              pid === "terminal" && terminalBusy
                ? `（运行中：${terminalProcess || "前台进程"}）`
                : "";

            return (
              <div
                key={pid}
                draggable
                onDragStart={(e) => handleTabDragStart(e, pid)}
                onDragEnd={() => {
                  setDraggingDockPanel(null);
                  setHoverZone(null);
                }}
                onDragOver={(e) => handleBarDragOver(e, slot)}
                onDrop={(e) => handleBarDrop(e, slot, idx)}
                onClick={() => setRightDockActive(slot, pid)}
                data-active={active ? "true" : "false"}
                title={`${meta.label}${busyHint} · 拖动可上下分栏或合并到同一横栏`}
                className="org-icon-btn group relative w-8 h-8 rounded-lg flex items-center justify-center cursor-grab active:cursor-grabbing shrink-0"
                style={{
                  opacity: isDragged ? 0.45 : 1,
                }}
              >
                <Icon className="w-[17px] h-[17px] shrink-0" />
                {pid === "terminal" && terminalBusy && (
                  <span
                    className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full animate-pulse"
                    style={{ backgroundColor: "#D97706" }}
                  />
                )}
                {meta.closable && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeRightDockPanel(pid);
                    }}
                    title="移回题库内联区"
                    className="opacity-0 group-hover:opacity-100 absolute -top-1 -right-1 w-4 h-4 rounded-full border flex items-center justify-center cursor-pointer transition-opacity"
                    style={{
                      background: "var(--org-surface)",
                      color: "var(--org-muted)",
                    }}
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Far-right Single Collapse Button (Obsidian top-right header style) */}
        {isTopSlot && (
          <button
            type="button"
            onClick={toggleRight}
            title="隐藏右侧栏（终端将继续在后台保活）"
            className="org-icon-btn w-8 h-8 rounded-lg border border-transparent hover:border-[var(--org-border)] flex items-center justify-center cursor-pointer shrink-0"
          >
            <PanelRightClose className="w-[17px] h-[17px]" />
          </button>
        )}
      </div>
    );
  };

  // Determine stable CSS flex placement for each permanently mounted panel
  const getPanelContainerProps = (pid: RightDockPanelId) => {
    const isTopActive = rightDockTop.includes(pid) && rightDockTopActive === pid;
    const isBottomActive = hasBottom && rightDockBottom.includes(pid) && rightDockBottomActive === pid;

    if (isTopActive) {
      return {
        ref: topPanelBoxRef,
        style: {
          order: 2,
          flexGrow: hasBottom ? rightSplitRatio : 1,
          flexShrink: 1,
          flexBasis: 0,
          minHeight: 0,
          display: "flex",
        } as React.CSSProperties,
      };
    }
    if (isBottomActive) {
      return {
        ref: bottomPanelBoxRef,
        style: {
          order: 5,
          flexGrow: 1 - rightSplitRatio,
          flexShrink: 1,
          flexBasis: 0,
          minHeight: 0,
          display: "flex",
        } as React.CSSProperties,
      };
    }
    // Inactive (still mounted! preserves xterm PTY and Chat history!)
    return {
      ref: undefined,
      style: {
        order: 6,
        flex: "0 0 0px",
        height: 0,
        minHeight: 0,
        overflow: "hidden",
        visibility: "hidden",
        pointerEvents: "none",
      } as React.CSSProperties,
    };
  };

  const hasIdeaDocked =
    rightDockTop.includes("question-idea") || rightDockBottom.includes("question-idea");
  const hasAnswerDocked =
    rightDockTop.includes("question-answer") || rightDockBottom.includes("question-answer");
  const hasInteractiveDocked =
    rightDockTop.includes("question-interactive") ||
    rightDockBottom.includes("question-interactive");

  const chatProps = getPanelContainerProps("chat");
  const termProps = getPanelContainerProps("terminal");
  const annoProps = getPanelContainerProps("annotations");
  const ideaProps = getPanelContainerProps("question-idea");
  const ansProps = getPanelContainerProps("question-answer");
  const interProps = getPanelContainerProps("question-interactive");

  return (
    <div
      ref={dockRef}
      className="relative h-full w-full flex flex-col min-h-0 overflow-hidden"
      style={{ background: "var(--org-surface)" }}
    >
      {/* Order 1: Top Slot Horizontal Tab Bar */}
      {renderSlotHeader("top", rightDockTop, rightDockTopActive, 1)}

      {/* Order 3: Resizable Divider (only when bottom slot has panels) */}
      {hasBottom && (
        <div
          onPointerDown={startResizeSplit}
          title="拖动调整上下分栏比例"
          style={{ order: 3 }}
          className="relative h-0 shrink-0 z-20 select-none"
        >
          <div className="group absolute inset-x-0 -top-1.5 h-3 cursor-row-resize flex items-center touch-none">
            <div
              className="w-full transition-all duration-100"
              style={{
                height: draggingDivider ? 3 : 1,
                background: draggingDivider ? "var(--org-accent)" : "var(--org-border)",
              }}
            />
            {!draggingDivider && (
              <div
                className="pointer-events-none absolute inset-x-0 h-[3px] opacity-0 group-hover:opacity-75 transition-opacity"
                style={{ background: "var(--org-accent)" }}
              />
            )}
          </div>
        </div>
      )}

      {/* Order 4: Bottom Slot Horizontal Tab Bar */}
      {hasBottom && renderSlotHeader("bottom", rightDockBottom, rightDockBottomActive, 4)}

      {/* Permanently Mounted Core Panels (NEVER unmounted on drag/tab switch/hide!) */}
      <div
        key="dock-chat"
        ref={chatProps.ref}
        style={chatProps.style}
        className="w-full flex-col overflow-hidden"
      >
        {chatPanel}
      </div>

      <div
        key="dock-terminal"
        ref={termProps.ref}
        style={termProps.style}
        className="w-full flex-col overflow-hidden"
      >
        {terminalPanel}
      </div>

      <div
        key="dock-annotations"
        ref={annoProps.ref}
        style={annoProps.style}
        className="w-full flex-col overflow-hidden"
      >
        {annotationsPanel}
      </div>

      {/* Optionally Docked Question Idea / Answer Panels */}
      {hasIdeaDocked && (
        <div
          key="dock-question-idea"
          ref={ideaProps.ref}
          style={ideaProps.style}
          className="w-full flex-col overflow-hidden"
        >
          {questionIdeaPanel}
        </div>
      )}

      {hasAnswerDocked && (
        <div
          key="dock-question-answer"
          ref={ansProps.ref}
          style={ansProps.style}
          className="w-full flex-col overflow-hidden"
        >
          {questionAnswerPanel}
        </div>
      )}

      {hasInteractiveDocked && (
        <div
          key="dock-question-interactive"
          ref={interProps.ref}
          style={interProps.style}
          className="w-full flex-col overflow-hidden"
        >
          {questionInteractivePanel}
        </div>
      )}

      {/* Drag Drop-Zone Overlay (only active while dragging a dock/question panel) */}
      {draggingDockPanel && (
        <div
          onDragOver={handleDockBodyDragOver}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setHoverZone(null);
            }
          }}
          onDrop={handleDockBodyDrop}
          className="absolute inset-x-0 top-11 bottom-0 z-40"
        >
          {hoverZone && (
            <div
              className="pointer-events-none absolute rounded-xl border-2 flex items-center justify-center transition-all duration-100"
              style={{
                borderColor: "var(--org-accent)",
                background: "color-mix(in srgb, var(--org-accent) 14%, transparent)",
                left: 8,
                right: 8,
                top: hoverZone.kind === "split" && hoverZone.slot === "bottom" ? "52%" : 8,
                bottom: hoverZone.kind === "split" && hoverZone.slot === "top" ? "52%" : 8,
              }}
            >
              <span
                className="px-3 py-1 rounded-full text-xs font-semibold shadow-sm"
                style={{
                  background: "var(--org-accent)",
                  color: "var(--org-accent-fg)",
                }}
              >
                {hoverZone.kind === "bar"
                  ? "合并到同一横栏（标签切换）"
                  : hoverZone.slot === "top"
                  ? "停靠到上方分栏"
                  : "停靠到下方分栏"}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
