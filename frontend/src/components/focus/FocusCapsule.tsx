import { useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw, Square, Timer } from "lucide-react";
import { formatFocusClock, useFocusStore } from "@/stores/focusStore";

const EDGE_MARGIN = 14;

/**
 * Draggable floating Focus Ball / Capsule constrained strictly inside the center <main> pane.
 * - Default: docked at bottom-right of <main> as a compact round orb.
 * - Hover: expands leftward when near the right half, rightward when near the left half.
 * - Anchored relative to the nearest horizontal edge (left or right), so when sidebars
 *   collapse/expand, a docked orb automatically glides along with the <main> boundary.
 */
export function FocusCapsule() {
  const running = useFocusStore((s) => s.running);
  const seconds = useFocusStore((s) => s.seconds);
  const capsuleVisible = useFocusStore((s) => s.capsuleVisible);
  const boundCourseTitle = useFocusStore((s) => s.boundCourseTitle);

  const toggleRunning = useFocusStore((s) => s.toggleRunning);
  const stop = useFocusStore((s) => s.stop);
  const reset = useFocusStore((s) => s.reset);
  const tick = useFocusStore((s) => s.tick);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  // Horizontal anchor: "right" (default bottom-right) or "left"
  const [pos, setPos] = useState<{
    anchorX: "left" | "right";
    offsetX: number;
    offsetBottom: number;
  }>({
    anchorX: "right",
    offsetX: EDGE_MARGIN,
    offsetBottom: EDGE_MARGIN,
  });

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => tick(), 1000);
    return () => window.clearInterval(id);
  }, [running, tick]);

  useEffect(() => {
    const el = rootRef.current;
    const parent = el?.offsetParent;
    if (!el || !parent) return;
    const observer = new ResizeObserver(() => {
      // Keep the orb on its current edge and slide the expanded controls inside the pane.
      const dx = Math.max(0, EDGE_MARGIN - el.offsetLeft)
        - Math.max(0, el.offsetLeft + el.offsetWidth + EDGE_MARGIN - parent.clientWidth);
      el.style.transform = `translateX(${dx}px)`;
      const limit = (offset: number, size: number) =>
        Math.min(offset, Math.max(0, size - el.offsetHeight - EDGE_MARGIN));
      setPos(p => ({
        ...p,
        offsetX: limit(p.offsetX, parent.clientWidth),
        offsetBottom: limit(p.offsetBottom, parent.clientHeight),
      }));
    });
    observer.observe(parent);
    observer.observe(el);
    return () => observer.disconnect();
  }, [capsuleVisible, pos.anchorX, pos.offsetX]);

  if (!capsuleVisible) return null;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Allow interactive buttons inside the expanded pill to handle clicks normally
    if ((e.target as HTMLElement).closest("button")) return;
    if (e.button !== 0) return;
    const parent = rootRef.current?.offsetParent as HTMLElement | null;
    if (!parent) return;

    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);

    const parentRect = parent.getBoundingClientRect();
    const ballSize = rootRef.current?.getBoundingClientRect().height || 40;
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const initialLeft =
      pos.anchorX === "left"
        ? pos.offsetX
        : parentRect.width - pos.offsetX - ballSize;
    const initialBottom = pos.offsetBottom;

    let moved = false;
    setDragging(true);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startClientX;
      const dy = ev.clientY - startClientY;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;

      const curRect = parent.getBoundingClientRect();
      const maxX = Math.max(EDGE_MARGIN, curRect.width - ballSize - EDGE_MARGIN);
      const maxBottom = Math.max(EDGE_MARGIN, curRect.height - ballSize - EDGE_MARGIN);
      const nextLeft = Math.max(EDGE_MARGIN, Math.min(maxX, initialLeft + dx));
      const nextBottom = Math.max(EDGE_MARGIN, Math.min(maxBottom, initialBottom - dy));

      const centerX = nextLeft + ballSize / 2;
      if (centerX <= curRect.width / 2) {
        setPos({
          anchorX: "left",
          offsetX: Math.round(nextLeft),
          offsetBottom: Math.round(nextBottom),
        });
      } else {
        setPos({
          anchorX: "right",
          offsetX: Math.round(Math.max(EDGE_MARGIN, curRect.width - nextLeft - ballSize)),
          offsetBottom: Math.round(nextBottom),
        });
      }
    };

    const onUp = () => {
      setDragging(false);
      try {
        if (target.hasPointerCapture(e.pointerId)) target.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
    };

    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  };

  const expandLeft = pos.anchorX === "right";
  const showExpanded = hovered && !dragging;

  return (
    <div
      ref={rootRef}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onPointerDown={handlePointerDown}
      style={{
        maxWidth: `calc(100% - ${2 * EDGE_MARGIN}px)`,
        bottom: pos.offsetBottom,
        left: pos.anchorX === "left" ? pos.offsetX : undefined,
        right: pos.anchorX === "right" ? pos.offsetX : undefined,
      }}
      className="absolute z-30 select-none"
    >
      <div
        className={`h-10 flex items-center rounded-full border shadow-lg backdrop-blur-sm overflow-hidden transition-all duration-200 ${
          expandLeft ? "flex-row-reverse" : "flex-row"
        } ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
        style={{
          background: "var(--org-surface)",
          borderColor: running ? "var(--org-accent)" : "var(--org-border)",
        }}
      >
        {/* Core Orb */}
        <div
          title={
            running
              ? `专注中 ${formatFocusClock(seconds)}（拖动可移动）`
              : "专注胶囊（悬停展开，拖动可移动）"
          }
          className="w-10 h-10 rounded-full flex items-center justify-center shrink-0"
          style={{
            color: running ? "var(--org-accent)" : "var(--org-fg)",
          }}
        >
          <Timer className={`w-5 h-5 ${running ? "animate-pulse" : ""}`} />
        </div>

        {/* Smooth Hover-Expanded Controls (expands leftward on right half, rightward on left half) */}
        <div
          className={`flex items-center gap-2 whitespace-nowrap overflow-hidden transition-[max-width,opacity,padding] duration-200 ease-out ${
            showExpanded
              ? `max-w-[260px] opacity-100 ${expandLeft ? "pl-3 pr-1" : "pr-3 pl-1"}`
              : "max-w-0 opacity-0 px-0 pointer-events-none"
          }`}
        >
          <span
            className="text-xs font-mono font-semibold tabular-nums"
            style={{ color: running ? "var(--org-accent)" : "var(--org-fg)" }}
          >
            {formatFocusClock(seconds)}
          </span>

          {boundCourseTitle && (
            <span
              className="text-[11px] max-w-[76px] truncate"
              style={{ color: "var(--org-muted)" }}
              title={boundCourseTitle}
            >
              {boundCourseTitle}
            </span>
          )}

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={toggleRunning}
              title={running ? "暂停" : "开始"}
              className="w-6 h-6 rounded-full flex items-center justify-center cursor-pointer transition-opacity hover:opacity-90"
              style={{
                background: "var(--org-accent)",
                color: "var(--org-accent-fg)",
              }}
            >
              {running ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3 ml-0.5" />}
            </button>

            <button
              type="button"
              onClick={stop}
              title="停止并结束本次计时"
              className="w-6 h-6 rounded-full flex items-center justify-center cursor-pointer transition-opacity hover:opacity-90"
              style={{
                background: "var(--org-accent)",
                color: "var(--org-accent-fg)",
              }}
            >
              <Square className="w-2.5 h-2.5 fill-current" />
            </button>

            <button
              type="button"
              onClick={reset}
              title="重置计时"
              className="w-6 h-6 rounded-full border flex items-center justify-center cursor-pointer hover:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface-subtle)" }}
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
