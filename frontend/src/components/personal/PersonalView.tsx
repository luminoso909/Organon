import { useMemo, useState } from "react";
import {
  CalendarDays,
  Eye,
  EyeOff,
  FolderOpen,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  Timer,
  User,
} from "lucide-react";
import { useCourseStore } from "@/stores/courseStore";
import {
  formatFocusClock,
  useFocusStore,
  type FocusHeatmapCell,
  type FocusReviewSummary,
  type FocusTimerMode,
} from "@/stores/focusStore";

interface PersonalViewProps {
  /** Reserved data hooks — leave unbound for now; pass real stats later. */
  heatmapData?: FocusHeatmapCell[];
  weeklyReview?: FocusReviewSummary;
  monthlyReview?: FocusReviewSummary;
}

const HEATMAP_WEEKS = 26;
const HEATMAP_DAYS = 7;

const MODE_OPTIONS: { id: FocusTimerMode; label: string }[] = [
  { id: "pomodoro25", label: "25 分钟" },
  { id: "pomodoro45", label: "45 分钟" },
  { id: "stopwatch", label: "自由正计" },
];

export function PersonalView({
  heatmapData = [],
  weeklyReview,
  monthlyReview,
}: PersonalViewProps) {
  const openLocalFolder = useCourseStore((s) => s.openLocalFolder);
  const mode = useFocusStore((s) => s.mode);
  const running = useFocusStore((s) => s.running);
  const seconds = useFocusStore((s) => s.seconds);
  const elapsedSeconds = useFocusStore((s) => s.elapsedSeconds);
  const capsuleVisible = useFocusStore((s) => s.capsuleVisible);
  const boundCourseTitle = useFocusStore((s) => s.boundCourseTitle);
  const setMode = useFocusStore((s) => s.setMode);
  const toggleRunning = useFocusStore((s) => s.toggleRunning);
  const stop = useFocusStore((s) => s.stop);
  const reset = useFocusStore((s) => s.reset);
  const setCapsuleVisible = useFocusStore((s) => s.setCapsuleVisible);

  const [reviewPeriod, setReviewPeriod] = useState<"week" | "month">("week");
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeReview: FocusReviewSummary =
    reviewPeriod === "week"
      ? weeklyReview ?? {
          period: "week",
          focusMinutes: null,
          chaptersRead: null,
          annotationsCount: null,
          wrongFixedCount: null,
        }
      : monthlyReview ?? {
          period: "month",
          focusMinutes: null,
          chaptersRead: null,
          annotationsCount: null,
          wrongFixedCount: null,
        };

  const heatmapGrid = useMemo(() => {
    const byDate = new Map(heatmapData.map((c) => [c.date, c]));
    const today = new Date();
    const totalCells = HEATMAP_WEEKS * HEATMAP_DAYS;
    const cols: FocusHeatmapCell[][] = [];
    for (let w = 0; w < HEATMAP_WEEKS; w++) {
      const col: FocusHeatmapCell[] = [];
      for (let d = 0; d < HEATMAP_DAYS; d++) {
        const offset = totalCells - 1 - (w * HEATMAP_DAYS + d);
        const dt = new Date(today);
        dt.setDate(today.getDate() - offset);
        const iso = dt.toISOString().slice(0, 10);
        col.push(byDate.get(iso) ?? { date: iso, minutes: 0, level: 0 });
      }
      cols.push(col);
    }
    return cols;
  }, [heatmapData]);

  const cellColor = (level: 0 | 1 | 2 | 3 | 4): string => {
    if (level === 0) return "var(--org-surface-subtle)";
    const pct = level === 1 ? 25 : level === 2 ? 48 : level === 3 ? 72 : 95;
    return `color-mix(in srgb, var(--org-accent) ${pct}%, var(--org-surface))`;
  };

  const handleOpenFolder = async () => {
    setError(null);
    try {
      await openLocalFolder("private_root");
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-8">
      <div className="org-content-container space-y-6">
        {/* Header aligned with 学习 */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <User className="w-5 h-5 shrink-0" style={{ color: "var(--org-accent)" }} />
            <h1 className="text-lg font-semibold">个人</h1>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleOpenFolder}
              title="打开个人目录（private）"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
              style={{ color: "var(--org-fg)" }}
            >
              <FolderOpen className="w-4 h-4" />
            </button>
            <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
            <button
              type="button"
              onClick={() => {
                setRefreshing(true);
                setTimeout(() => setRefreshing(false), 350);
              }}
              disabled={refreshing}
              title="刷新个人统计"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] disabled:opacity-50"
              style={{ color: "var(--org-fg)" }}
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {error && (
          <div className="text-xs px-3.5 py-2.5 rounded-xl border border-red-300 text-red-600 bg-red-50/70">
            {error}
          </div>
        )}

        {/* 1. Focus Capsule Card */}
        <section
          className="rounded-2xl border p-5 space-y-4"
          style={{ background: "var(--org-surface)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Timer className="w-4 h-4" style={{ color: "var(--org-accent)" }} />
              <span>专注胶囊</span>
              {boundCourseTitle && (
                <span
                  className="text-xs font-normal px-2 py-0.5 rounded-full"
                  style={{ background: "var(--org-accent-soft)", color: "var(--org-accent)" }}
                >
                  {boundCourseTitle}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => setCapsuleVisible(!capsuleVisible)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs cursor-pointer hover:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
            >
              {capsuleVisible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              <span>{capsuleVisible ? "隐藏角落胶囊" : "显示角落胶囊"}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="text-3xl font-mono font-bold tracking-wider">
              {formatFocusClock(seconds)}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {MODE_OPTIONS.map((opt) => {
                const active = mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setMode(opt.id)}
                    className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer"
                    style={{
                      background: active ? "var(--org-accent-soft)" : "var(--org-surface-subtle)",
                      borderColor: active ? "var(--org-accent)" : "var(--org-border)",
                      color: active ? "var(--org-accent)" : "var(--org-muted)",
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={toggleRunning}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-opacity hover:opacity-90"
                style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
              >
                {running ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{running ? "暂停" : "开始"}</span>
              </button>

              {(running || elapsedSeconds > 0) && (
                <button
                  type="button"
                  onClick={stop}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-opacity hover:opacity-90"
                  style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>停止</span>
                </button>
              )}

              <button
                type="button"
                onClick={reset}
                title="重置计时"
                className="p-1.5 rounded-lg border cursor-pointer hover:border-[var(--org-accent)]"
                style={{ background: "var(--org-surface-subtle)" }}
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </section>

        {/* 2. Activity Heatmap + Weekly/Monthly Review (data hooks reserved) */}
        <section
          className="rounded-2xl border p-5 space-y-4"
          style={{ background: "var(--org-surface)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <CalendarDays className="w-4 h-4" style={{ color: "var(--org-accent)" }} />
              <span>专注热力图与复盘</span>
            </div>

            <div className="flex items-center gap-1 text-xs">
              {(["week", "month"] as const).map((p) => {
                const active = reviewPeriod === p;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setReviewPeriod(p)}
                    className="px-2.5 py-1 rounded-lg border cursor-pointer"
                    style={{
                      background: active ? "var(--org-accent-soft)" : "var(--org-surface-subtle)",
                      borderColor: active ? "var(--org-accent)" : "var(--org-border)",
                      color: active ? "var(--org-accent)" : "var(--org-muted)",
                    }}
                  >
                    {p === "week" ? "本周复盘" : "本月复盘"}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 26-Week Heatmap Grid */}
          <div className="overflow-x-auto pb-1">
            <div className="inline-flex gap-1">
              {heatmapGrid.map((col, wIdx) => (
                <div key={wIdx} className="flex flex-col gap-1">
                  {col.map((cell) => (
                    <div
                      key={cell.date}
                      title={`${cell.date} · ${cell.minutes} 分钟`}
                      className="w-3 h-3 rounded-[3px] border"
                      style={{
                        background: cellColor(cell.level),
                        borderColor: "var(--org-border)",
                      }}
                    />
                  ))}
                </div>
              ))}
            </div>
          </div>

          {/* Summary Metrics Slots (unbound placeholders ready for future data) */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
            {[
              {
                label: "专注时长",
                value: activeReview.focusMinutes !== null ? `${activeReview.focusMinutes}m` : "—",
              },
              {
                label: "阅读章节",
                value: activeReview.chaptersRead !== null ? `${activeReview.chaptersRead}` : "—",
              },
              {
                label: "高价值批注",
                value:
                  activeReview.annotationsCount !== null
                    ? `${activeReview.annotationsCount}`
                    : "—",
              },
              {
                label: "攻克错题",
                value:
                  activeReview.wrongFixedCount !== null ? `${activeReview.wrongFixedCount}` : "—",
              },
            ].map((m) => (
              <div
                key={m.label}
                className="rounded-xl border px-3.5 py-2.5 space-y-0.5"
                style={{ background: "var(--org-surface-subtle)" }}
              >
                <div className="text-[11px]" style={{ color: "var(--org-muted)" }}>
                  {m.label}
                </div>
                <div className="text-base font-mono font-semibold">{m.value}</div>
              </div>
            ))}
          </div>
        </section>

        {/* 3. Reserved Private Diary Area */}
        <div
          className="rounded-2xl border border-dashed px-6 py-10 text-center text-xs"
          style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
        >
          个人日记空间（预留 · 本地目录 private/）
        </div>
      </div>
    </div>
  );
}
