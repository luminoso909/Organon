import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  GripVertical,
  Lightbulb,
  NotebookPen,
  Pencil,
  Save,
} from "lucide-react";
import { MarkdownRenderer } from "@/components/document/MarkdownRenderer";
import { DOCK_DRAG_MIME } from "@/components/layout/RightDock";
import { QuestionPracticeBox } from "@/components/problems/QuestionPracticeBox";
import { useCourseStore } from "@/stores/courseStore";
import {
  useWorkspaceStore,
  type QuestionPanelPlacement,
  type RightDockPanelId,
} from "@/stores/workspaceStore";
import type { QuestionUnitItem } from "@/types/api";

interface QuestionPanelCommonProps {
  question: QuestionUnitItem | null;
  placement: QuestionPanelPlacement;
  onChangePlacement: (next: QuestionPanelPlacement) => void;
  compact?: boolean;
  fillHeight?: boolean;
}

export function QuestionIdeaPanel({
  question,
  fillHeight = false,
}: QuestionPanelCommonProps) {
  const updateQuestion = useCourseStore((s) => s.updateQuestion);
  const setDraggingDockPanel = useWorkspaceStore((s) => s.setDraggingDockPanel);

  const ideaBlock = question?.blocks.find((b) => b.type === "idea");
  const initialContent = ideaBlock?.content ?? "";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(initialContent);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEditing(false);
    setDraft(ideaBlock?.content ?? "");
  }, [question?.id, ideaBlock?.content]);

  const handleSave = async () => {
    if (!question) return;
    setSaving(true);
    try {
      await updateQuestion(question.id, { idea_md: draft });
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const handleDragStart = (e: React.DragEvent) => {
    const pid: RightDockPanelId = "question-idea";
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData(DOCK_DRAG_MIME, pid);
      e.dataTransfer.setData("text/plain", pid);
    } catch {
      // Ignore
    }
    setDraggingDockPanel(pid);
  };

  const hasNote = Boolean(ideaBlock?.content?.trim());

  return (
    <section
      className={`flex flex-col overflow-hidden ${
        fillHeight ? "h-full w-full" : "rounded-2xl border"
      }`}
      style={{ background: "var(--org-surface)" }}
    >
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
          <NotebookPen className="w-4 h-4 shrink-0" style={{ color: "var(--org-accent)" }} />
          <span className="truncate">笔记</span>
        </span>

        <div
          className="flex items-center gap-1.5 shrink-0"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {question && !editing && hasNote && (
            <button
              type="button"
              onClick={() => {
                setDraft(ideaBlock?.content ?? "");
                setEditing(true);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer transition-colors hover:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface)" }}
            >
              <Pencil className="w-3.5 h-3.5" />
              编辑
            </button>
          )}
          {question && (editing || !hasNote) && (
            <>
              {editing && (
                <button
                  type="button"
                  onClick={() => {
                    setDraft(ideaBlock?.content ?? "");
                    setEditing(false);
                  }}
                  className="px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer"
                >
                  取消
                </button>
              )}
              <button
                type="button"
                disabled={saving || draft === initialContent}
                onClick={handleSave}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-45"
                style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? "保存中" : "保存"}
              </button>
            </>
          )}
        </div>
      </div>

      <div className={`${fillHeight ? "flex-1 min-h-0 overflow-y-auto" : ""} px-5 py-4`}>
        {!question ? null : editing || !hasNote ? (
          <textarea
            rows={fillHeight ? 8 : 4}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border text-sm outline-none focus:border-[var(--org-accent)] resize-y"
            style={{ background: "var(--org-bg)" }}
          />
        ) : (
          <MarkdownRenderer content={ideaBlock?.content ?? ""} />
        )}
      </div>
    </section>
  );
}

export function QuestionAnswerPanel({
  question,
  fillHeight = false,
}: QuestionPanelCommonProps) {
  const updateQuestion = useCourseStore((s) => s.updateQuestion);
  const setDraggingDockPanel = useWorkspaceStore((s) => s.setDraggingDockPanel);

  const answerBlock = question?.blocks.find((b) => b.type === "answer");
  const hintMd = String(question?.extra_meta?.hint_md ?? "").trim();

  // Mutually exclusive reveal state: "none" | "hint" | "answer"
  const [revealMode, setRevealMode] = useState<"none" | "hint" | "answer">(
    question?.answer_revealed ? "answer" : "none"
  );

  useEffect(() => {
    setRevealMode(question?.answer_revealed ? "answer" : "none");
  }, [question?.id, question?.answer_revealed]);

  const handleToggleHint = () => {
    if (!question) return;
    if (revealMode === "hint") {
      setRevealMode("none");
      return;
    }
    if (question.answer_revealed) {
      void updateQuestion(question.id, { answer_revealed: false });
    }
    setRevealMode("hint");
  };

  const handleToggleAnswer = () => {
    if (!question) return;
    const nextReveal = revealMode !== "answer";
    setRevealMode(nextReveal ? "answer" : "none");
    void updateQuestion(question.id, { answer_revealed: nextReveal });
  };

  const handleDragStart = (e: React.DragEvent) => {
    const pid: RightDockPanelId = "question-answer";
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData(DOCK_DRAG_MIME, pid);
      e.dataTransfer.setData("text/plain", pid);
    } catch {
      // Ignore
    }
    setDraggingDockPanel(pid);
  };

  return (
    <section
      className={`flex flex-col overflow-hidden ${
        fillHeight ? "h-full w-full" : "rounded-2xl border"
      }`}
      style={{ background: "var(--org-surface)" }}
    >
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
          <CheckCircle2
            className="w-4 h-4 shrink-0"
            style={{ color: "var(--org-accent)" }}
          />
          <span className="truncate">解答</span>
        </span>

        <div
          className="flex items-center gap-1.5 shrink-0"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {question && (
            <>
              <button
                type="button"
                onClick={handleToggleHint}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer transition-colors hover:border-[var(--org-accent)]"
                style={{
                  background:
                    revealMode === "hint" ? "var(--org-accent-soft)" : "var(--org-surface)",
                  borderColor:
                    revealMode === "hint" ? "var(--org-accent)" : "var(--org-border)",
                  color: revealMode === "hint" ? "var(--org-accent)" : "var(--org-fg)",
                }}
              >
                <Lightbulb className="w-3.5 h-3.5" />
                {revealMode === "hint" ? "收起提示" : "查看提示"}
              </button>

              <button
                type="button"
                onClick={handleToggleAnswer}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer"
                style={{
                  background:
                    revealMode === "answer" ? "var(--org-surface)" : "var(--org-accent)",
                  color:
                    revealMode === "answer" ? "var(--org-fg)" : "var(--org-accent-fg)",
                  border:
                    revealMode === "answer" ? "1px solid var(--org-border)" : "none",
                }}
              >
                {revealMode === "answer" ? (
                  <>
                    <EyeOff className="w-3.5 h-3.5" />
                    收起答案
                  </>
                ) : (
                  <>
                    <Eye className="w-3.5 h-3.5" />
                    查看答案
                  </>
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {revealMode !== "none" && (
        <div className={`${fillHeight ? "flex-1 min-h-0 overflow-y-auto" : ""} px-5 py-4`}>
          {!question ? null : revealMode === "hint" ? (
            <MarkdownRenderer content={hintMd || "_本题暂无预生成提示_"} />
          ) : (
            <div className="space-y-4">
              <MarkdownRenderer content={answerBlock?.content ?? "_暂无解答_"} />
              {question.status === "todo" && (
                <div className="pt-3 border-t flex flex-wrap items-center gap-2 text-xs">
                  <span style={{ color: "var(--org-muted)" }}>标记掌握情况：</span>
                  <button
                    type="button"
                    onClick={() => updateQuestion(question.id, { status: "mastered" })}
                    className="inline-flex items-center gap-1 px-3 py-1 rounded-lg font-medium cursor-pointer"
                    style={{ background: "var(--org-accent-soft)", color: "var(--org-accent)" }}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    已掌握
                  </button>
                  <button
                    type="button"
                    onClick={() => updateQuestion(question.id, { status: "wrong" })}
                    className="px-3 py-1 rounded-lg border cursor-pointer hover:border-red-300 hover:text-red-600"
                  >
                    记入错题
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function QuestionInteractivePanel({
  question,
  fillHeight = false,
}: QuestionPanelCommonProps) {
  return <QuestionPracticeBox key={question?.id} question={question} fillHeight={fillHeight} />;
}

/** Live-synced wrapper for RightDock or standalone Main Tab */
export function ActiveQuestionInteractivePanel({ compact = false }: { compact?: boolean }) {
  const questions = useCourseStore((s) => s.questions);
  const selectedQuestionId = useCourseStore((s) => s.selectedQuestionId);
  const placement = useWorkspaceStore((s) => s.questionInteractivePlacement);
  const setPlacement = useWorkspaceStore((s) => s.setQuestionPanelPlacement);
  const activeQuestion =
    questions.find((q) => q.id === selectedQuestionId) ?? questions[0] ?? null;

  return (
    <QuestionInteractivePanel
      question={activeQuestion}
      placement={placement}
      onChangePlacement={(p) => setPlacement("interactive", p)}
      compact={compact}
      fillHeight
    />
  );
}

/** Live-synced wrapper for RightDock or standalone Main Tab */
export function ActiveQuestionIdeaPanel({ compact = false }: { compact?: boolean }) {
  const questions = useCourseStore((s) => s.questions);
  const selectedQuestionId = useCourseStore((s) => s.selectedQuestionId);
  const placement = useWorkspaceStore((s) => s.questionIdeaPlacement);
  const setPlacement = useWorkspaceStore((s) => s.setQuestionPanelPlacement);
  const activeQuestion =
    questions.find((q) => q.id === selectedQuestionId) ?? questions[0] ?? null;

  return (
    <QuestionIdeaPanel
      question={activeQuestion}
      placement={placement}
      onChangePlacement={(p) => setPlacement("idea", p)}
      compact={compact}
      fillHeight
    />
  );
}

/** Live-synced wrapper for RightDock or standalone Main Tab */
export function ActiveQuestionAnswerPanel({ compact = false }: { compact?: boolean }) {
  const questions = useCourseStore((s) => s.questions);
  const selectedQuestionId = useCourseStore((s) => s.selectedQuestionId);
  const placement = useWorkspaceStore((s) => s.questionAnswerPlacement);
  const setPlacement = useWorkspaceStore((s) => s.setQuestionPanelPlacement);
  const activeQuestion =
    questions.find((q) => q.id === selectedQuestionId) ?? questions[0] ?? null;

  return (
    <QuestionAnswerPanel
      question={activeQuestion}
      placement={placement}
      onChangePlacement={(p) => setPlacement("answer", p)}
      compact={compact}
      fillHeight
    />
  );
}
