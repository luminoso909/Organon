import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  ImagePlus,
  Loader2,
  PenLine,
  RotateCcw,
  Save,
  Send,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import { ApiError, apiFetch } from "@/api/client";
import { AutoHeightIframe } from "@/components/common/AutoHeightIframe";
import { MarkdownRenderer } from "@/components/document/MarkdownRenderer";
import { DOCK_DRAG_MIME } from "@/components/layout/RightDock";
import { useCourseStore } from "@/stores/courseStore";
import { useWorkspaceStore, type RightDockPanelId } from "@/stores/workspaceStore";
import type {
  ChoiceData,
  ChoiceSubQuestion,
  PracticeAIFeedback,
  QuestionPracticeState,
  QuestionUnitItem,
} from "@/types/api";

// Keep writes ordered even when switching questions remounts the editor.
const choiceSaves = new Map<string, Promise<string[] | null>>();

interface QuestionPracticeBoxProps {
  question: QuestionUnitItem | null;
  fillHeight?: boolean;
}

function normalizeQType(raw: string): string {
  if (raw === "problem") return "calculation";
  if (raw === "creative") return "synthesis";
  return raw;
}

export function QuestionPracticeBox({
  question,
  fillHeight = false,
}: QuestionPracticeBoxProps) {
  const upsertQuestionLocal = useCourseStore((s) => s.upsertQuestionLocal);
  const setDraggingDockPanel = useWorkspaceStore((s) => s.setDraggingDockPanel);

  const qtype = normalizeQType(question?.question_type ?? "calculation");
  const choiceData = (question?.extra_meta?.choice_data ?? null) as ChoiceData | null;
  const practice = (question?.extra_meta?.practice ?? {}) as QuestionPracticeState;
  const interactiveBlock = question?.blocks.find(
    (b) => b.type === "interactive" && b.content.trim()
  );

  const subQuestions: ChoiceSubQuestion[] = useMemo(() => {
    if (!choiceData) return [];
    if (Array.isArray(choiceData.sub_questions) && choiceData.sub_questions.length > 0) {
      return choiceData.sub_questions;
    }
    if (choiceData.options && choiceData.options.length > 0) {
      return [
        {
          index: 0,
          options: choiceData.options,
          correct_options: choiceData.correct_options ?? [],
          multi: choiceData.multi,
        },
      ];
    }
    return [];
  }, [choiceData]);

  const [subIdx, setSubIdx] = useState(0);
  const savedAnswer = practice.user_answer ?? "";
  const [answerDraft, setAnswerDraft] = useState(savedAnswer);
  const [draftBase, setDraftBase] = useState(savedAnswer);
  const conflicted = draftBase !== savedAnswer && answerDraft !== savedAnswer;
  const [feynmanDraft, setFeynmanDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [uploadingImg, setUploadingImg] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const saveSeqRef = useRef<number>(0);

  const regenToken = String(question?.extra_meta?.regenerated_at ?? "");

  useEffect(() => {
    const p = (question?.extra_meta?.practice ?? {}) as QuestionPracticeState;
    setSubIdx(0);
    setAnswerDraft(p.user_answer ?? "");
    setDraftBase(p.user_answer ?? "");
    setFeynmanDraft("");
    setNotice(null);
    setError(null);
    saveSeqRef.current += 1;
  }, [question?.id, regenToken]);

  // Follow remote updates only while the editor has no unsaved changes.
  useEffect(() => {
    if (answerDraft === draftBase || answerDraft === savedAnswer) {
      setDraftBase(savedAnswer);
      setAnswerDraft(savedAnswer);
    }
  }, [savedAnswer, answerDraft, draftBase]);

  const reportFailure = (err: unknown) => {
    setNotice(null);
    setError(String(err));
    if (err instanceof ApiError && err.status === 409) {
      void useCourseStore.getState().loadQuestions().catch(() => {});
    }
  };

  const safeSubIdx = subQuestions.length > 0 ? Math.min(subIdx, subQuestions.length - 1) : 0;
  const curSub = subQuestions[safeSubIdx] ?? null;

  const curSubSaved = useMemo(() => {
    const subMap = practice.choice_sub_answers ?? {};
    const entry = subMap[String(safeSubIdx)];
    if (entry) {
      return {
        selected: entry.selected ?? [],
        checked: Boolean(entry.checked),
      };
    }
    if (safeSubIdx === 0) {
      return {
        selected: practice.choice_selected ?? [],
        checked: Boolean(practice.choice_checked),
      };
    }
    return { selected: [], checked: false };
  }, [practice.choice_sub_answers, practice.choice_selected, practice.choice_checked, safeSubIdx]);

  const [localSelected, setLocalSelected] = useState<string[]>(curSubSaved.selected);
  const [localChecked, setLocalChecked] = useState<boolean>(curSubSaved.checked);

  useEffect(() => {
    setLocalSelected(curSubSaved.selected);
    setLocalChecked(curSubSaved.checked);
  }, [question?.id, safeSubIdx, curSubSaved.selected.join(","), curSubSaved.checked]);

  const handleDragStart = (e: React.DragEvent) => {
    const pid: RightDockPanelId = "question-interactive";
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData(DOCK_DRAG_MIME, pid);
      e.dataTransfer.setData("text/plain", pid);
    } catch {
      // Ignore
    }
    setDraggingDockPanel(pid);
  };

  const handleSaveDraft = async () => {
    if (!question) return;
    const qid = question.id;
    const seq = ++saveSeqRef.current;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiFetch<QuestionUnitItem>(
        `/api/questions/${encodeURIComponent(qid)}/practice/save`,
        {
          method: "POST",
          body: JSON.stringify({ user_answer: answerDraft, expected_answer: draftBase }),
        }
      );
      upsertQuestionLocal(updated);
      setDraftBase(answerDraft);
      if (seq === saveSeqRef.current) setNotice("已保存");
    } catch (err) {
      reportFailure(err);
    } finally {
      setSaving(false);
    }
  };

  const handleEvaluate = async () => {
    if (!question) return;
    const qid = question.id;
    const seq = ++saveSeqRef.current;
    setEvaluating(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiFetch<QuestionUnitItem>(
        `/api/questions/${encodeURIComponent(qid)}/practice/evaluate`,
        {
          method: "POST",
          body: JSON.stringify({ user_answer: answerDraft, expected_answer: draftBase }),
        }
      );
      upsertQuestionLocal(updated);
      setDraftBase(answerDraft);
      if (seq === saveSeqRef.current && qtype === "essay") {
        setNotice("已生成评阅并展开解答");
      }
    } catch (err) {
      reportFailure(err);
    } finally {
      setEvaluating(false);
    }
  };

  const persistChoiceSub = (selected: string[], checked: boolean) => {
    if (!question) return;
    const qid = question.id;
    const targetSubIdx = safeSubIdx;
    setError(null);
    const key = JSON.stringify([qid, targetSubIdx]);
    const previous = choiceSaves.get(key) ?? Promise.resolve(curSubSaved.selected);
    const save: Promise<string[] | null> = previous.then(async (expected) => {
      try {
        if (!expected) return null;
        const updated = await apiFetch<QuestionUnitItem>(
          `/api/questions/${encodeURIComponent(qid)}/practice/save`,
          {
            method: "POST",
            body: JSON.stringify({
              expected_selected: expected,
              choice_selected: selected,
              choice_checked: checked,
              choice_sub_index: targetSubIdx,
            }),
          }
        );
        upsertQuestionLocal(updated);
        return selected;
      } catch (err) {
        reportFailure(err);
        return null;
      } finally {
        if (choiceSaves.get(key) === save) choiceSaves.delete(key);
      }
    });
    choiceSaves.set(key, save);
  };

  const handleChoiceSelect = (key: string) => {
    if (!curSub) return;
    const isMulti = Boolean(curSub.multi);
    if (!isMulti) {
      const next = [key];
      setLocalSelected(next);
      setLocalChecked(true);
      void persistChoiceSub(next, true);
      return;
    }
    if (localChecked) return;
    setLocalSelected((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key].sort()
    );
  };

  const handleChoiceConfirmMulti = () => {
    if (localSelected.length === 0) return;
    setLocalChecked(true);
    void persistChoiceSub(localSelected, true);
  };

  const handleChoiceReset = () => {
    setLocalSelected([]);
    setLocalChecked(false);
    void persistChoiceSub([], false);
  };

  const handleUploadProofImage = async (file: File) => {
    if (!question) return;
    setUploadingImg(true);
    setError(null);
    setNotice(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const updated = await apiFetch<QuestionUnitItem>(
        `/api/questions/${encodeURIComponent(question.id)}/practice/proof-image`,
        {
          method: "POST",
          body: form,
        }
      );
      upsertQuestionLocal(updated);
      setNotice("图片已保存");
    } catch (err) {
      reportFailure(err);
    } finally {
      setUploadingImg(false);
    }
  };

  const handleDeleteProofImage = async (filename: string) => {
    if (!question) return;
    setError(null);
    try {
      const updated = await apiFetch<QuestionUnitItem>(
        `/api/questions/${encodeURIComponent(question.id)}/practice/proof-image/${encodeURIComponent(
          filename
        )}`,
        { method: "DELETE" }
      );
      upsertQuestionLocal(updated);
    } catch (err) {
      reportFailure(err);
    }
  };

  const handleFeynmanSubmit = async (reset = false) => {
    if (!question) return;
    setEvaluating(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiFetch<QuestionUnitItem>(
        `/api/questions/${encodeURIComponent(question.id)}/practice/feynman`,
        {
          method: "POST",
          body: JSON.stringify({
            explanation: reset ? "" : feynmanDraft, reset, expected_revision: practice.updated_at ?? "",
          }),
        }
      );
      upsertQuestionLocal(updated);
      if (!reset) setFeynmanDraft((draft) => draft === feynmanDraft ? "" : draft);
    } catch (err) {
      reportFailure(err);
    } finally {
      setEvaluating(false);
    }
  };

  const renderFeedbackCard = (fb: PracticeAIFeedback) => (
    <div
      className="rounded-xl border p-4 space-y-2.5 text-sm"
      style={{ background: "var(--org-surface-subtle)" }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-xs">
          <Sparkles className="w-3.5 h-3.5" style={{ color: "var(--org-accent)" }} />
          <span>{fb.mode === "score" ? "AI 评分" : "AI 评价"}</span>
        </div>
        {fb.mode === "score" && typeof fb.score === "number" && (
          <div className="flex items-center gap-2">
            {typeof fb.is_correct === "boolean" && (
              <span
                className="text-xs px-2 py-0.5 rounded-full font-medium"
                style={{
                  background: fb.is_correct
                    ? "rgba(16, 185, 129, 0.14)"
                    : "rgba(239, 68, 68, 0.12)",
                  color: fb.is_correct ? "#059669" : "#DC2626",
                }}
              >
                {fb.is_correct ? "正确" : "有误"}
              </span>
            )}
            <span
              className="text-sm font-mono font-bold px-2.5 py-0.5 rounded-full"
              style={{
                background: "var(--org-accent-soft)",
                color: "var(--org-accent)",
              }}
            >
              {fb.score} / {fb.max_score ?? 100}
            </span>
          </div>
        )}
      </div>

      {fb.stale && (
        <div
          className="rounded-lg border px-2.5 py-1.5 text-xs"
          style={{
            background: "rgba(245, 158, 11, 0.08)",
            borderColor: "rgba(245, 158, 11, 0.32)",
            color: "#B45309",
          }}
        >
          提示：你在评阅期间修改了作答，以下反馈对应修改前的版本，可重新提交评阅。
        </div>
      )}

      {fb.truncated && fb.truncation_notice && (
        <div
          className="rounded-lg border px-2.5 py-1.5 text-xs"
          style={{
            background: "rgba(245, 158, 11, 0.08)",
            borderColor: "rgba(245, 158, 11, 0.32)",
            color: "#B45309",
          }}
        >
          {fb.truncation_notice}
        </div>
      )}

      <div className="text-sm leading-relaxed">
        <MarkdownRenderer content={fb.summary} />
      </div>

      {fb.matched_points && fb.matched_points.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs font-medium" style={{ color: "#059669" }}>
            答对要点
          </div>
          <ul className="list-disc pl-5 text-xs space-y-0.5">
            {fb.matched_points.map((pt, i) => (
              <li key={i}>{pt}</li>
            ))}
          </ul>
        </div>
      )}

      {fb.missing_points && fb.missing_points.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs font-medium text-red-600">缺失要点</div>
          <ul className="list-disc pl-5 text-xs space-y-0.5">
            {fb.missing_points.map((pt, i) => (
              <li key={i}>{pt}</li>
            ))}
          </ul>
        </div>
      )}

      {fb.strengths && fb.strengths.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs font-medium" style={{ color: "#059669" }}>
            优点
          </div>
          <ul className="list-disc pl-5 text-xs space-y-0.5">
            {fb.strengths.map((pt, i) => (
              <li key={i}>{pt}</li>
            ))}
          </ul>
        </div>
      )}

      {fb.weaknesses && fb.weaknesses.length > 0 && (
        <div className="space-y-1">
          <div className="text-xs font-medium text-amber-600">不足</div>
          <ul className="list-disc pl-5 text-xs space-y-0.5">
            {fb.weaknesses.map((pt, i) => (
              <li key={i}>{pt}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );

  const turns = practice.feynman_turns ?? [];
  const lastTurn = turns[turns.length - 1];
  const feynmanCompleted = Boolean(lastTurn?.completed) || turns.length >= 5;
  const proofImages = practice.proof_images ?? [];

  const evalBtnLabelMap: Record<string, string> = {
    calculation: "AI 评分",
    short_answer: "AI 评分",
    essay: "提交评价",
    proof: "AI 评价",
    synthesis: "AI 评价",
  };
  const placeholderMap: Record<string, string> = {
    calculation: "输入最终计算结果（支持纯数字或 LaTeX 如 \\frac{1}{2}）...",
    short_answer: "输入简答要点...",
    essay: "输入你的论述与分析...",
    code: "输入代码实现、输出预测或改错...",
    proof: "输入推导过程（支持 LaTeX），或上传手写推导图片...",
    synthesis: "输入你的综合思路...",
  };

  return (
    <section
      className={`flex flex-col overflow-hidden ${
        fillHeight ? "h-full w-full" : "rounded-2xl border"
      }`}
      style={{ background: "var(--org-surface)" }}
    >
      {/* Unified Panel Header (identical typography/height/drag handle as Notes & Answer) */}
      <div
        draggable
        onDragStart={handleDragStart}
        onDragEnd={() => setDraggingDockPanel(null)}
        title="可拖动此栏停靠到题干右侧或工作台右侧栏"
        className="min-h-[44px] px-3.5 py-2 border-b text-sm font-semibold flex flex-wrap items-center justify-between gap-2 shrink-0 select-none cursor-grab active:cursor-grabbing"
        style={{ background: "var(--org-surface-subtle)" }}
      >
        <span className="flex items-center gap-2 min-w-0">
          <GripVertical className="w-4 h-4 opacity-45 shrink-0" />
          <PenLine className="w-4 h-4 shrink-0" style={{ color: "var(--org-accent)" }} />
          <span className="truncate">作答区</span>
        </span>

        <div
          className="flex items-center gap-1.5 shrink-0"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {notice && (
            <span className="text-xs font-normal" style={{ color: "var(--org-accent)" }}>
              {notice}
            </span>
          )}

          {/* Choice sub-question prev / next switcher */}
          {qtype === "choice" && subQuestions.length > 1 && (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                disabled={safeSubIdx <= 0}
                onClick={() => setSubIdx((i) => Math.max(0, i - 1))}
                title="上一题"
                className="w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-35"
                style={{ background: "var(--org-surface)" }}
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs font-mono px-1.5" style={{ color: "var(--org-muted)" }}>
                {safeSubIdx + 1}/{subQuestions.length}
              </span>
              <button
                type="button"
                disabled={safeSubIdx >= subQuestions.length - 1}
                onClick={() => setSubIdx((i) => Math.min(subQuestions.length - 1, i + 1))}
                title="下一题"
                className="w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-35"
                style={{ background: "var(--org-surface)" }}
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {qtype === "choice" && localChecked && (
            <button
              type="button"
              onClick={handleChoiceReset}
              title="重做本题"
              className="w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer hover:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}

          {qtype === "feynman" && turns.length > 0 && (
            <button
              type="button"
              disabled={evaluating}
              onClick={() => handleFeynmanSubmit(true)}
              title="重新开始"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-normal cursor-pointer hover:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
            >
              <RotateCcw className="w-3 h-3" />
              重置
            </button>
          )}
        </div>
      </div>

      {/* Unified Body */}
      <div
        className={`${fillHeight ? "flex-1 min-h-0 overflow-y-auto" : ""} ${
          qtype === "interactive" && interactiveBlock ? "bg-white" : "px-5 py-4"
        }`}
      >
        {!question ? (
          <div className="text-xs" style={{ color: "var(--org-muted)" }}>
            请选择一道题目开始作答。
          </div>
        ) : qtype === "interactive" ? (
          interactiveBlock ? (
            <AutoHeightIframe
              title={question.title}
              html={interactiveBlock.content}
              minHeight={fillHeight ? 320 : 260}
              maxHeight={3200}
            />
          ) : (
            <div className="text-xs" style={{ color: "var(--org-muted)" }}>
              本题无交互画布。
            </div>
          )
        ) : qtype === "choice" ? (
          <div className="space-y-3">
            {!curSub || curSub.options.length === 0 ? (
              <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                未解析到选项，请直接阅读题干并查看解答。
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {curSub.options.map((opt) => {
                    const picked = localSelected.includes(opt.key);
                    const correctSet = new Set(curSub.correct_options);
                    const right = correctSet.has(opt.key);
                    let borderColor = "var(--org-border)";
                    let bg = "var(--org-bg)";
                    if (localChecked) {
                      if (right) {
                        borderColor = "#10B981";
                        bg = "rgba(16, 185, 129, 0.10)";
                      } else if (picked && !right) {
                        borderColor = "#EF4444";
                        bg = "rgba(239, 68, 68, 0.10)";
                      }
                    } else if (picked) {
                      borderColor = "var(--org-accent)";
                      bg = "var(--org-accent-soft)";
                    }

                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => handleChoiceSelect(opt.key)}
                        className="text-left px-3.5 py-2.5 rounded-xl border transition-all cursor-pointer flex items-start gap-2.5"
                        style={{ background: bg, borderColor }}
                      >
                        <span
                          className="w-6 h-6 rounded-lg font-mono text-xs font-semibold flex items-center justify-center shrink-0 border mt-0.5"
                          style={{
                            background: picked ? "var(--org-accent)" : "var(--org-surface)",
                            color: picked ? "var(--org-accent-fg)" : "var(--org-fg)",
                            borderColor: picked ? "var(--org-accent)" : "var(--org-border)",
                          }}
                        >
                          {opt.key}
                        </span>
                        <div className="text-sm leading-snug flex-1 min-w-0 overflow-x-auto [&_.org-md]:text-sm [&_.org-md_p]:my-0">
                          <MarkdownRenderer
                            content={opt.text.replace(/^\*\*\s+/, "").trim()}
                          />
                        </div>
                        {localChecked && right && (
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-1 text-emerald-600" />
                        )}
                        {localChecked && picked && !right && (
                          <XCircle className="w-4 h-4 shrink-0 mt-1 text-red-500" />
                        )}
                      </button>
                    );
                  })}
                </div>

                {curSub.multi && !localChecked && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={localSelected.length === 0}
                      onClick={handleChoiceConfirmMulti}
                      className="px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-45"
                      style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                    >
                      确认选项
                    </button>
                  </div>
                )}

                {localChecked && curSub.correct_options.length > 0 && (() => {
                  const correctSet = new Set(curSub.correct_options);
                  const isCorrect =
                    localSelected.length === correctSet.size &&
                    localSelected.every((k) => correctSet.has(k));
                  return (
                    <div
                      className="text-xs px-3 py-2 rounded-lg flex items-center gap-2 font-medium"
                      style={{
                        background: isCorrect
                          ? "rgba(16, 185, 129, 0.12)"
                          : "rgba(239, 68, 68, 0.10)",
                        color: isCorrect ? "#059669" : "#DC2626",
                      }}
                    >
                      {isCorrect ? (
                        <>
                          <Check className="w-4 h-4 shrink-0" />
                          <span>正确（{curSub.correct_options.join("、")}）</span>
                        </>
                      ) : (
                        <>
                          <XCircle className="w-4 h-4 shrink-0" />
                          <span>
                            已选 {localSelected.join("、") || "无"} · 正确选项为{" "}
                            {curSub.correct_options.join("、")}
                          </span>
                        </>
                      )}
                    </div>
                  );
                })()}
              </>
            )}
            {error && <div className="text-xs text-red-600">{error}</div>}
          </div>
        ) : qtype === "feynman" ? (
          <div className="space-y-3">
            {turns.length > 0 && (
              <div className="space-y-2.5">
                {turns.map((t) => (
                  <div
                    key={t.round}
                    className="rounded-xl border p-3.5 space-y-2 text-sm"
                    style={{ background: "var(--org-bg)" }}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold">第 {t.round} 轮</span>
                      <span
                        className="font-mono font-semibold px-2 py-0.5 rounded-full"
                        style={{
                          background: "var(--org-accent-soft)",
                          color: "var(--org-accent)",
                        }}
                      >
                        {t.ai_score} / 100
                      </span>
                    </div>
                    <div
                      className="px-3 py-2 rounded-lg text-xs whitespace-pre-wrap"
                      style={{ background: "var(--org-surface)" }}
                    >
                      {t.user_explanation}
                    </div>
                    <div className="text-xs leading-relaxed">
                      <MarkdownRenderer content={t.ai_feedback} />
                    </div>
                    {t.ai_followup && (
                      <div
                        className="px-3 py-2 rounded-lg border text-xs"
                        style={{
                          background: "var(--org-accent-soft)",
                          borderColor: "var(--org-accent-ring)",
                        }}
                      >
                        <span className="font-semibold mr-1" style={{ color: "var(--org-accent)" }}>
                          追问：
                        </span>
                        {t.ai_followup}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {feynmanCompleted && feynmanDraft && (
              <label className="block text-xs">
                本轮已完成，以下草稿尚未提交。可复制或重置后继续编辑。
                <textarea readOnly rows={4} value={feynmanDraft} className="mt-2 w-full text-sm" />
              </label>
            )}
            {!feynmanCompleted && (
              <div className="space-y-2">
                <textarea
                  rows={4}
                  value={feynmanDraft}
                  onChange={(e) => setFeynmanDraft(e.target.value)}
                  placeholder={
                    turns.length === 0
                      ? "用自己的话把核心概念讲给外行听..."
                      : "针对上面的追问继续补充或修正..."
                  }
                  className="w-full px-3 py-2 rounded-xl border text-sm outline-none focus:border-[var(--org-accent)] resize-y"
                  style={{ background: "var(--org-bg)" }}
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={evaluating || !feynmanDraft.trim()}
                    onClick={() => handleFeynmanSubmit(false)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-45"
                    style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                  >
                    {evaluating ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    {evaluating ? "评阅中..." : `提交第 ${turns.length + 1} 轮`}
                  </button>
                </div>
              </div>
            )}
            {error && <div className="text-xs text-red-600">{error}</div>}
          </div>
        ) : (
          /* Unified Text / Calculation / Short Answer / Essay / Code / Proof / Synthesis Box */
          <div className="space-y-3">
            {conflicted && (
              <div role="alert" className="space-y-2 text-xs">
                <p>另一窗口已修改答案。你的草稿已保留，最新答案如下。</p>
                <div className="whitespace-pre-wrap break-words">{savedAnswer || "（空）"}</div>
                <div className="flex gap-3 underline">
                  <button onClick={() => { setAnswerDraft(savedAnswer); setError(null); }}>采用最新答案</button>
                  <button onClick={() => { setDraftBase(savedAnswer); setError(null); }}>保留草稿，稍后保存</button>
                </div>
              </div>
            )}
            <textarea
              rows={qtype === "calculation" ? 3 : qtype === "essay" || qtype === "code" ? 6 : 4}
              value={answerDraft}
              onChange={(e) => setAnswerDraft(e.target.value)}
              placeholder={placeholderMap[qtype] ?? "输入你的作答..."}
              className={`w-full px-3 py-2 rounded-xl border text-sm outline-none focus:border-[var(--org-accent)] resize-y ${
                qtype === "code" || qtype === "calculation" ? "font-mono" : ""
              }`}
              style={{ background: "var(--org-bg)" }}
            />

            {qtype === "proof" && proofImages.length > 0 && (
              <div className="space-y-2">
                {proofImages.map((img) => (
                  <div
                    key={img.filename}
                    className="rounded-xl border p-3 space-y-2"
                    style={{ background: "var(--org-bg)" }}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono truncate" style={{ color: "var(--org-muted)" }}>
                        {img.filename}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDeleteProofImage(img.filename)}
                        className="p-1 rounded hover:text-red-500 cursor-pointer"
                        title="删除图片"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <img
                      src={`/api/questions/${encodeURIComponent(
                        question.id
                      )}/practice/proof-image/${encodeURIComponent(img.filename)}`}
                      alt={img.filename}
                      className="max-h-56 rounded-lg border object-contain"
                    />
                    {img.ocr_latex && (
                      <div
                        className="rounded-lg border p-2.5 text-xs"
                        style={{ background: "var(--org-surface)" }}
                      >
                        <MarkdownRenderer content={img.ocr_latex} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                {qtype === "proof" && (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleUploadProofImage(f);
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      disabled={uploadingImg}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-50"
                      style={{ background: "var(--org-surface)" }}
                    >
                      {uploadingImg ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ImagePlus className="w-3.5 h-3.5" />
                      )}
                      上传图片
                    </button>
                  </>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving || conflicted}
                  onClick={handleSaveDraft}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-50"
                  style={{ background: "var(--org-surface)" }}
                >
                  {saving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  保存
                </button>

                {qtype !== "code" && (
                  <button
                    type="button"
                    disabled={conflicted || evaluating || (!answerDraft.trim() && proofImages.length === 0)}
                    onClick={handleEvaluate}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-45"
                    style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                  >
                    {evaluating ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    {evaluating ? "评阅中..." : evalBtnLabelMap[qtype] ?? "AI 评价"}
                  </button>
                )}
              </div>
            </div>

            {error && <div className="text-xs text-red-600">{error}</div>}
            {practice.ai_feedback && renderFeedbackCard(practice.ai_feedback)}
          </div>
        )}
      </div>
    </section>
  );
}
