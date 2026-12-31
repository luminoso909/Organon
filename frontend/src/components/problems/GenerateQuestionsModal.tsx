import { useEffect, useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  ListChecks,
  Loader2,
  Minimize2,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { dispatchTerminalCLITask, isTerminalCLIMode } from "@/lib/activeModel";
import { useCourseStore } from "@/stores/courseStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import type {
  ChapterDetail,
  QuestionDifficulty,
  QuestionType,
} from "@/types/api";

interface GenerateQuestionsModalProps {
  open: boolean;
  chapter: ChapterDetail;
  onClose: () => void;
  inChapterProblemBank?: boolean;
  replaceRoundNumber?: number | null;
}

const DIFFICULTY_TIERS: Array<{
  id: QuestionDifficulty;
  label: string;
  mixDesc: string;
  weights: Array<[QuestionDifficulty, number]>;
}> = [
  { id: "easy", label: "Easy", mixDesc: "100% 基础题", weights: [["easy", 1.0]] },
  {
    id: "medium",
    label: "Medium",
    mixDesc: "40% Easy · 60% Medium",
    weights: [
      ["easy", 0.4],
      ["medium", 0.6],
    ],
  },
  {
    id: "hard",
    label: "Hard",
    mixDesc: "20% Easy · 40% Medium · 40% Hard",
    weights: [
      ["easy", 0.2],
      ["medium", 0.4],
      ["hard", 0.4],
    ],
  },
  {
    id: "expert",
    label: "Expert",
    mixDesc: "30% Medium · 40% Hard · 30% Expert",
    weights: [
      ["medium", 0.3],
      ["hard", 0.4],
      ["expert", 0.3],
    ],
  },
];

const QUESTION_TYPE_OPTIONS: Array<{
  id: QuestionType;
  label: string;
  hint: string;
}> = [
  { id: "choice", label: "选择", hint: "纯客观 A/B/C/D 诊断选项" },
  { id: "calculation", label: "计算", hint: "求解具体数值/闭式解，AI 评分" },
  { id: "short_answer", label: "简答", hint: "名词解释/填空/要点，AI 评分" },
  { id: "essay", label: "论述", hint: "案例与多视角分析，AI 评阅" },
  { id: "interactive", label: "交互", hint: "围绕 HTML5 交互组件作答" },
  { id: "code", label: "代码", hint: "写代码、读代码或改错" },
  { id: "proof", label: "推导", hint: "严谨证明，支持文字与传图" },
  { id: "feynman", label: "费曼反问", hint: "2~5 轮讲解追问，逐轮评分" },
  { id: "synthesis", label: "综合", hint: "跨章节/跨学科综合，AI 软评价" },
];

const DIFF_ORDER: Record<QuestionDifficulty, number> = {
  easy: 0,
  medium: 1,
  hard: 2,
  expert: 3,
};

function previewDifficultyMix(tier: QuestionDifficulty, count: number): Record<string, number> {
  const n = Math.max(1, Math.min(Math.round(count) || 1, 30));
  if (n === 1) return { [tier]: 1 };
  const def = DIFFICULTY_TIERS.find((t) => t.id === tier) ?? DIFFICULTY_TIERS[1];
  const exact = def.weights.map(([lvl, w]) => [lvl, n * w] as const);
  const floors: Record<string, number> = {};
  for (const [lvl, val] of exact) floors[lvl] = Math.floor(val);
  const rem = n - Object.values(floors).reduce((a, b) => a + b, 0);
  const ranked = [...exact].sort((a, b) => {
    const fracDiff = b[1] - Math.floor(b[1]) - (a[1] - Math.floor(a[1]));
    if (Math.abs(fracDiff) > 1e-9) return fracDiff;
    return DIFF_ORDER[b[0]] - DIFF_ORDER[a[0]];
  });
  for (let i = 0; i < rem; i++) {
    floors[ranked[i % ranked.length][0]] += 1;
  }
  return floors;
}

export function GenerateQuestionsModal({
  open,
  chapter,
  onClose,
  inChapterProblemBank = false,
  replaceRoundNumber = null,
}: GenerateQuestionsModalProps) {
  const {
    questions,
    quizJobsByChapter,
    startChapterQuizJob,
    cancelQuizJob,
    setQuizJobMinimized,
    dismissQuizJob,
    deleteChapterRound,
  } = useCourseStore();
  const settings = useSettingsStore((s) => s.settings);
  const openTab = useWorkspaceStore((s) => s.openTab);

  const job = quizJobsByChapter[chapter.id] ?? null;
  const isRunning = job?.status === "running";

  const [direction, setDirection] = useState("");
  const [difficulty, setDifficulty] = useState<QuestionDifficulty>("medium");
  const [count, setCount] = useState<number>(10);
  const [countText, setCountText] = useState<string>("10");
  const [selectedTypes, setSelectedTypes] = useState<QuestionType[]>([
    "choice",
    "calculation",
    "short_answer",
  ]);

  const [dispatchingTerminal, setDispatchingTerminal] = useState(false);
  const [terminalDispatchedMsg, setTerminalDispatchedMsg] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const chapterQuestions = useMemo(
    () => questions.filter((q) => q.chapter_id === chapter.id),
    [questions, chapter.id]
  );

  useEffect(() => {
    if (!open) return;
    if (job) {
      setQuizJobMinimized(chapter.id, false);
    }
    const preset = chapter.quiz_preset;
    const roundItems =
      replaceRoundNumber != null
        ? chapterQuestions.filter((q) => q.round_number === replaceRoundNumber)
        : [];
    if (roundItems.length > 0) {
      const prevDir = String(roundItems[0].extra_meta?.direction ?? "");
      const prevTier = roundItems[0].extra_meta?.requested_tier as QuestionDifficulty | undefined;
      const prevTypes = Array.from(new Set(roundItems.map((q) => q.question_type)));
      setDirection(prevDir);
      setDifficulty(
        prevTier && ["easy", "medium", "hard", "expert"].includes(prevTier)
          ? prevTier
          : preset?.difficulty ?? "medium"
      );
      setCount(roundItems.length);
      setCountText(String(roundItems.length));
      setSelectedTypes(prevTypes.length > 0 ? prevTypes : ["choice", "calculation", "short_answer"]);
    } else {
      setDirection("");
      setDifficulty(preset?.difficulty ?? "medium");
      const c = preset?.count ?? 10;
      setCount(c);
      setCountText(String(c));
      setSelectedTypes(
        preset?.question_types && preset.question_types.length > 0
          ? preset.question_types
          : ["choice", "calculation", "short_answer"]
      );
    }
    setLocalError(null);
    setTerminalDispatchedMsg(null);
  }, [open, chapter.id, chapter.quiz_preset, replaceRoundNumber]);

  const roundsSummary = useMemo(() => {
    const map = new Map<number, number>();
    for (const q of chapterQuestions) {
      map.set(q.round_number, (map.get(q.round_number) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [chapterQuestions]);

  const mixPreview = useMemo(
    () => previewDifficultyMix(difficulty, count),
    [difficulty, count]
  );

  if (!open) return null;

  const busy = isRunning || dispatchingTerminal;
  const activeError = localError || (job?.status === "error" ? job.error : null);

  const toggleType = (t: QuestionType) => {
    setSelectedTypes((prev) => {
      if (prev.includes(t)) {
        if (prev.length <= 1) return prev;
        return prev.filter((x) => x !== t);
      }
      return [...prev, t];
    });
  };

  const handleCountChange = (val: string) => {
    const digits = val.replace(/[^\d]/g, "");
    setCountText(digits);
    if (digits) {
      setCount(Math.max(1, Math.min(30, parseInt(digits, 10))));
    }
  };

  const handleCountBlur = () => {
    const n = Math.max(1, Math.min(30, parseInt(countText, 10) || 10));
    setCount(n);
    setCountText(String(n));
  };

  const handleMinimizeToBackground = () => {
    if (job) {
      setQuizJobMinimized(chapter.id, true);
    }
    onClose();
  };

  const handleCloseOrMinimize = () => {
    if (isRunning) {
      handleMinimizeToBackground();
    } else {
      if (job?.status === "done" || job?.status === "error") {
        dismissQuizJob(chapter.id);
      }
      onClose();
    }
  };

  const handleGenerate = async () => {
    if (busy || selectedTypes.length === 0) return;
    setLocalError(null);
    setTerminalDispatchedMsg(null);

    if (isTerminalCLIMode(settings)) {
      setDispatchingTerminal(true);
      try {
        const res = await dispatchTerminalCLITask({
          task_kind: "questions",
          course_id: chapter.course_id,
          chapter_id: chapter.id,
          params: {
            direction: direction.trim(),
            difficulty,
            count,
            question_types: selectedTypes,
          },
        });
        setTerminalDispatchedMsg(
          `${res.summary}（${res.cli}）。你可以关闭此弹窗在右侧终端观察出题与 Python 验算过程，写盘后题库将自动热同步。`
        );
      } catch (err) {
        setLocalError(String(err));
      } finally {
        setDispatchingTerminal(false);
      }
      return;
    }

    // Launch resilient background job in courseStore (survives modal minimize & tab switching!)
    startChapterQuizJob(chapter, {
      direction: direction.trim(),
      difficulty,
      count,
      question_types: selectedTypes,
      ...(replaceRoundNumber != null ? { replace_round_number: replaceRoundNumber } : {}),
    });
  };

  const handleDeleteRound = async (roundNum: number) => {
    setLocalError(null);
    try {
      await deleteChapterRound(chapter.id, roundNum);
    } catch (err) {
      setLocalError(String(err));
    }
  };

  const goToProblemBank = () => {
    if (isRunning) {
      setQuizJobMinimized(chapter.id, true);
    } else if (job) {
      dismissQuizJob(chapter.id);
    }
    onClose();
    if (!inChapterProblemBank) {
      openTab({
        id: `problems:chapter:${chapter.id}`,
        kind: "problems",
        title: `Ch.${chapter.chapter_number} 题库`,
        courseId: chapter.course_id,
        chapterId: chapter.id,
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(15, 23, 42, 0.36)", backdropFilter: "blur(3px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleCloseOrMinimize();
      }}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border shadow-2xl overflow-hidden"
        style={{ background: "var(--org-surface)" }}
      >
        {/* Modal Header with Minimize-to-Background button */}
        <div
          className="px-6 py-4 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ background: "var(--org-bg)" }}
        >
          <div className="min-w-0">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <ListChecks className="w-4 h-4 shrink-0" style={{ color: "var(--org-accent)" }} />
              {replaceRoundNumber != null
                ? `重新生成第 ${replaceRoundNumber} 轮习题`
                : "新生成一轮习题"}
            </h2>
            <p className="text-xs truncate mt-0.5" style={{ color: "var(--org-muted)" }}>
              Ch.{chapter.chapter_number} · {chapter.title}
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {isRunning && (
              <button
                type="button"
                onClick={handleMinimizeToBackground}
                title="最小化到后台继续生成（可自由切换页面阅读）"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)]"
                style={{ background: "var(--org-surface)", color: "var(--org-fg)" }}
              >
                <Minimize2 className="w-3.5 h-3.5" />
                后台运行
              </button>
            )}
            <button
              type="button"
              onClick={handleCloseOrMinimize}
              title={isRunning ? "最小化到后台继续运行" : "关闭"}
              className="p-1.5 rounded-lg cursor-pointer hover:bg-[var(--org-hover)]"
              style={{ color: "var(--org-muted)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-5">
          {roundsSummary.length > 0 && (
            <div
              className="rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-2.5"
              style={{ background: "var(--org-surface-subtle)" }}
            >
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium" style={{ color: "var(--org-muted)" }}>
                  本章已有 {chapterQuestions.length} 题：
                </span>
                {roundsSummary.map(([rn, cnt]) => (
                  <span
                    key={rn}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border"
                    style={{ background: "var(--org-surface)" }}
                  >
                    <span className="font-medium">第 {rn} 轮</span>
                    <span className="font-mono text-[11px]" style={{ color: "var(--org-muted)" }}>
                      {cnt} 题
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleDeleteRound(rn)}
                      title={`删除整轮（第 ${rn} 轮），后续轮次将自动前移补齐`}
                      className="opacity-55 hover:opacity-100 hover:text-red-500 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
              <button
                type="button"
                onClick={goToProblemBank}
                className="text-xs font-medium cursor-pointer hover:underline"
                style={{ color: "var(--org-accent)" }}
              >
                前往题库查看 →
              </button>
            </div>
          )}

          {chapter.quiz_preset?.rationale && (
            <div
              className="text-xs px-3.5 py-2.5 rounded-xl border flex items-center gap-2"
              style={{
                background: "var(--org-accent-soft)",
                borderColor: "var(--org-accent-ring)",
                color: "var(--org-accent)",
              }}
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>已按本章结构预选推荐难度与题型：{chapter.quiz_preset.rationale}</span>
            </div>
          )}

          {/* 1. Direction */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold block">题目方向</label>
            <textarea
              rows={2}
              value={direction}
              disabled={busy}
              onChange={(e) => setDirection(e.target.value)}
              placeholder="输入题目侧重方向，留空则均衡覆盖全章..."
              className="w-full px-3.5 py-2.5 rounded-xl border text-sm outline-none focus:border-[var(--org-accent)] resize-none"
              style={{ background: "var(--org-surface-subtle)" }}
            />
          </div>

          {/* 2. Difficulty Tier */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold">题目难度</label>
              <span className="text-[11px] font-mono" style={{ color: "var(--org-muted)" }}>
                本轮预计：
                {Object.entries(mixPreview)
                  .filter(([, v]) => v > 0)
                  .map(([k, v]) => `${v} ${k.toUpperCase()}`)
                  .join(" + ")}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {DIFFICULTY_TIERS.map((tier) => {
                const active = difficulty === tier.id;
                return (
                  <button
                    key={tier.id}
                    type="button"
                    disabled={busy}
                    onClick={() => setDifficulty(tier.id)}
                    className="p-3 rounded-xl border text-left cursor-pointer transition-all"
                    style={{
                      background: active ? "var(--org-accent-soft)" : "var(--org-surface)",
                      borderColor: active ? "var(--org-accent)" : "var(--org-border)",
                    }}
                  >
                    <div
                      className="text-sm font-semibold flex items-center justify-between"
                      style={{ color: active ? "var(--org-accent)" : "var(--org-fg)" }}
                    >
                      <span>{tier.label}</span>
                      {active && <Check className="w-3.5 h-3.5" />}
                    </div>
                    <div
                      className="text-[11px] mt-1 leading-snug"
                      style={{ color: "var(--org-muted)" }}
                    >
                      {tier.mixDesc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Question Count */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3">
            <div>
              <div className="text-xs font-semibold">题目数量</div>
              <div className="text-[11px] mt-0.5" style={{ color: "var(--org-muted)" }}>
                默认 10 题覆盖整章要点，支持最小化到后台静默生成与数值审校
              </div>
            </div>
            <div className="flex items-center gap-2">
              {[5, 10, 15, 20].map((presetNum) => (
                <button
                  key={presetNum}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setCount(presetNum);
                    setCountText(String(presetNum));
                  }}
                  className="px-2.5 py-1 rounded-lg border text-xs font-mono cursor-pointer"
                  style={{
                    background:
                      count === presetNum ? "var(--org-accent-soft)" : "var(--org-surface-subtle)",
                    borderColor: count === presetNum ? "var(--org-accent)" : "var(--org-border)",
                    color: count === presetNum ? "var(--org-accent)" : "var(--org-fg)",
                  }}
                >
                  {presetNum}
                </button>
              ))}
              <input
                type="text"
                inputMode="numeric"
                disabled={busy}
                value={countText}
                onChange={(e) => handleCountChange(e.target.value)}
                onBlur={handleCountBlur}
                className="w-16 px-2.5 py-1 rounded-lg border text-sm font-mono text-center outline-none focus:border-[var(--org-accent)]"
                style={{ background: "var(--org-surface-subtle)" }}
              />
              <span className="text-xs" style={{ color: "var(--org-muted)" }}>
                题
              </span>
            </div>
          </div>

          {/* 4. Question Types */}
          <div className="space-y-2">
            <label className="text-xs font-semibold block">题型组合</label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {QUESTION_TYPE_OPTIONS.map((opt) => {
                const selected = selectedTypes.includes(opt.id);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={busy}
                    onClick={() => toggleType(opt.id)}
                    className="px-3 py-2.5 rounded-xl border text-left cursor-pointer transition-all"
                    style={{
                      background: selected
                        ? "var(--org-accent-soft)"
                        : "var(--org-surface-subtle)",
                      borderColor: selected ? "var(--org-accent)" : "var(--org-border)",
                    }}
                  >
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span style={{ color: selected ? "var(--org-accent)" : "var(--org-fg)" }}>
                        {opt.label}
                      </span>
                      <span
                        className="w-4 h-4 rounded flex items-center justify-center border"
                        style={{
                          background: selected ? "var(--org-accent)" : "transparent",
                          borderColor: selected ? "var(--org-accent)" : "var(--org-border-strong)",
                          color: "var(--org-accent-fg)",
                        }}
                      >
                        {selected && <Check className="w-3 h-3" />}
                      </span>
                    </div>
                    <div
                      className="text-[11px] mt-1 leading-snug"
                      style={{ color: "var(--org-muted)" }}
                    >
                      {opt.hint}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live Background Job Progress */}
          {job && job.status === "running" && (
            <div
              className="rounded-xl border p-3.5 space-y-2"
              style={{
                background: "var(--org-accent-soft)",
                borderColor: "var(--org-accent-ring)",
              }}
            >
              <div
                className="flex items-center justify-between text-xs font-medium"
                style={{ color: "var(--org-accent)" }}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span className="truncate">{job.statusMsg || "正在后台生成..."}</span>
                </span>
                <span className="font-mono shrink-0 ml-2">
                  {job.doneCount}/{job.totalCount}
                </span>
              </div>
              <div
                className="h-1.5 rounded-full overflow-hidden"
                style={{ background: "var(--org-surface)" }}
              >
                <div
                  className="h-full transition-all duration-300"
                  style={{
                    width: `${
                      job.totalCount > 0 ? Math.round((job.doneCount / job.totalCount) * 100) : 0
                    }%`,
                    background: "var(--org-accent)",
                  }}
                />
              </div>
              {job.savedQuestions.length > 0 && (
                <div className="text-[11px] space-y-0.5 max-h-24 overflow-y-auto pt-1">
                  {job.savedQuestions.map((q, i) => (
                    <div key={q.id} className="truncate" style={{ color: "var(--org-fg)" }}>
                      ✓ {i + 1}. [{q.question_type} · {q.difficulty}] {q.title}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {job && job.status === "done" && (
            <div
              className="rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3"
              style={{
                background: "var(--org-accent-soft)",
                borderColor: "var(--org-accent-ring)",
                color: "var(--org-accent)",
              }}
            >
              <div className="flex items-center gap-2 text-xs font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  第 {job.roundNumber ?? 1} 轮已生成 {job.doneCount} 题（{job.savedQuestions.filter(q => q.review?.verified === true).length} 题通过核验，
                  {job.savedQuestions.filter(q => q.review?.verified !== true).length} 题待复核
                  {job.fixedCount > 0 ? `，审校自动修正 ${job.fixedCount} 题` : ""}）
                </span>
              </div>
              <button
                type="button"
                onClick={goToProblemBank}
                className="px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
              >
                {inChapterProblemBank ? "关闭并做题" : "前往本章题库做题 →"}
              </button>
            </div>
          )}

          {terminalDispatchedMsg && !busy && (
            <div
              className="rounded-xl border p-3.5 text-xs space-y-2"
              style={{
                background: "var(--org-accent-soft)",
                borderColor: "var(--org-accent-ring)",
                color: "var(--org-accent)",
              }}
            >
              <div className="flex items-start gap-2 font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{terminalDispatchedMsg}</span>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1 rounded-lg text-xs font-medium cursor-pointer"
                  style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                >
                  关闭弹窗并查看终端
                </button>
              </div>
            </div>
          )}

          {activeError && (
            <div className="text-xs px-3.5 py-2.5 rounded-xl border border-red-300 text-red-600 bg-red-50/70">
              {activeError}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="px-6 py-3.5 border-t flex items-center justify-between gap-3 shrink-0"
          style={{ background: "var(--org-bg)" }}
        >
          <span className="text-xs" style={{ color: "var(--org-muted)" }}>
            {replaceRoundNumber != null
              ? `生成完成并审校后将替换原第 ${replaceRoundNumber} 轮（中途失败保留原题）`
              : `将作为本章第 ${(roundsSummary[roundsSummary.length - 1]?.[0] ?? 0) + 1} 轮习题归档`}
          </span>
          <div className="flex items-center gap-2">
            {isRunning ? (
              <button
                type="button"
                onClick={handleMinimizeToBackground}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)]"
                style={{ background: "var(--org-surface)" }}
              >
                <Minimize2 className="w-3.5 h-3.5" />
                最小化到后台
              </button>
            ) : (
              <button
                type="button"
                onClick={handleCloseOrMinimize}
                className="px-4 py-2 rounded-xl border text-xs font-medium cursor-pointer"
                style={{ background: "var(--org-surface)" }}
              >
                关闭
              </button>
            )}
            {isRunning ? (
              <button
                type="button"
                onClick={() => cancelQuizJob(chapter.id)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border text-xs font-medium cursor-pointer transition-opacity hover:opacity-85"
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
                disabled={busy || selectedTypes.length === 0}
                onClick={handleGenerate}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium cursor-pointer disabled:opacity-50"
                style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                {busy
                  ? "派发终端中..."
                  : replaceRoundNumber != null
                  ? `重生成第 ${replaceRoundNumber} 轮（${count} 题）`
                  : `生成 ${count} 道精选习题`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
