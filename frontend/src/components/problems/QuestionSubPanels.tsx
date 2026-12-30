import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  FileCode2,
  GripVertical,
  LayoutPanelLeft,
  Lightbulb,
  Pencil,
  Save,
} from "lucide-react";
import { AutoHeightIframe } from "@/components/common/AutoHeightIframe";
import { MarkdownRenderer } from "@/components/document/MarkdownRenderer";
import { DOCK_DRAG_MIME } from "@/components/layout/RightDock";
import { useCourseStore } from "@/stores/courseStore";
import {
  useWorkspaceStore,
  type QuestionPanelPlacement,
  type RightDockPanelId,
} from "@/stores/workspaceStore";
import type { QuestionUnitItem } from "@/types/api";

const PLACEMENT_OPTIONS: Array<{ value: QuestionPanelPlacement; label: string }> = [
  { value: "inline", label: "题干下方（内联）" },
  { value: "side-top", label: "题干右侧 · 上半栏" },
  { value: "side-bottom", label: "题干右侧 · 下半栏" },
  { value: "side-tab", label: "题干右侧 · 标签合并" },
  { value: "right-dock-top", label: "工作台右侧栏 · 上方" },
  { value: "right-dock-bottom", label: "工作台右侧栏 · 下方" },
  { value: "tab", label: "独立主标签页（自由分栏）" },
];

function PlacementSelect({
  value,
  onChange,
}: {
  value: QuestionPanelPlacement;
  onChange: (next: QuestionPanelPlacement) => void;
}) {
  return (
    <label
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs cursor-pointer transition-colors hover:border-[var(--org-accent)]"
      style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
      title="自由分栏/停靠位置"
    >
      <LayoutPanelLeft className="w-3.5 h-3.5 shrink-0" />
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as QuestionPanelPlacement)}
        className="bg-transparent outline-none cursor-pointer text-xs"
        style={{ color: "var(--org-fg)" }}
      >
        {PLACEMENT_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </label>
  );
}

interface QuestionPanelCommonProps {
  question: QuestionUnitItem | null;
  placement: QuestionPanelPlacement;
  onChangePlacement: (next: QuestionPanelPlacement) => void;
  compact?: boolean;
  fillHeight?: boolean;
}

export function QuestionIdeaPanel({
  question,
  placement,
  onChangePlacement,
  fillHeight = false,
}: QuestionPanelCommonProps) {
  const updateQuestion = useCourseStore((s) => s.updateQuestion);
  const setDraggingDockPanel = useWorkspaceStore((s) => s.setDraggingDockPanel);

  const ideaBlock = question?.blocks.find((b) => b.type === "idea");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(ideaBlock?.content ?? "");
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
        title="可拖动此栏停靠到工作台右侧栏或题干右侧"
        className="min-h-[44px] px-3.5 py-2 border-b text-sm font-semibold flex flex-wrap items-center justify-between gap-2 shrink-0 select-none cursor-grab active:cursor-grabbing"
        style={{ background: "var(--org-surface-subtle)" }}
      >
        <span className="flex items-center gap-2 min-w-0">
          <GripVertical className="w-4 h-4 opacity-45 shrink-0" />
          <Lightbulb className="w-4 h-4 shrink-0" style={{ color: "var(--org-accent)" }} />
          <span className="truncate">想法与解法</span>
        </span>

        <div
          className="flex items-center gap-1.5 shrink-0"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <PlacementSelect value={placement} onChange={onChangePlacement} />
          {question && !editing && (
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
              {ideaBlock?.content?.trim() ? "编辑" : "记录"}
            </button>
          )}
          {question && editing && (
            <>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={handleSave}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer"
                style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? "保存中" : "保存"}
              </button>
            </>
          )}
        </div>
      </div>

      <div className={`${fillHeight ? "flex-1 min-h-0 overflow-y-auto" : ""} px-4 py-3.5`}>
        {!question ? (
          <div className="text-xs" style={{ color: "var(--org-muted)" }}>
            请在练习题库中选择一道题目，此处会实时同步显示该题的个人想法。
          </div>
        ) : editing ? (
          <textarea
            autoFocus
            rows={fillHeight ? 8 : 5}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="写下你的演算思路、易错点或几何直觉..."
            className="w-full px-3 py-2 rounded-xl border text-sm font-mono outline-none focus:border-[var(--org-accent)] resize-y"
            style={{ background: "var(--org-surface-subtle)" }}
          />
        ) : ideaBlock?.content?.trim() ? (
          <MarkdownRenderer content={ideaBlock.content} />
        ) : (
          <div className="text-xs leading-relaxed" style={{ color: "var(--org-muted)" }}>
            暂无个人想法
          </div>
        )}
      </div>
    </section>
  );
}

export function QuestionAnswerPanel({
  question,
  placement,
  onChangePlacement,
  compact = false,
  fillHeight = false,
}: QuestionPanelCommonProps) {
  const updateQuestion = useCourseStore((s) => s.updateQuestion);
  const setDraggingDockPanel = useWorkspaceStore((s) => s.setDraggingDockPanel);

  const answerBlock = question?.blocks.find((b) => b.type === "answer");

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
        title="可拖动此栏停靠到工作台右侧栏或题干右侧"
        className="min-h-[44px] px-3.5 py-2 border-b text-sm font-semibold flex flex-wrap items-center justify-between gap-2 shrink-0 select-none cursor-grab active:cursor-grabbing"
        style={{ background: "var(--org-surface-subtle)" }}
      >
        <span className="flex items-center gap-2 min-w-0">
          <GripVertical className="w-4 h-4 opacity-45 shrink-0" />
          <CheckCircle2
            className="w-4 h-4 shrink-0"
            style={{ color: "var(--org-accent)" }}
          />
          <span className="truncate">{compact ? "标准答案" : "标准答案与分步解析"}</span>
        </span>

        <div
          className="flex items-center gap-1.5 shrink-0"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <PlacementSelect value={placement} onChange={onChangePlacement} />
          {question && (
            <button
              type="button"
              onClick={() =>
                updateQuestion(question.id, { answer_revealed: !question.answer_revealed })
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium cursor-pointer"
              style={{
                background: question.answer_revealed
                  ? "var(--org-surface)"
                  : "var(--org-accent)",
                color: question.answer_revealed
                  ? "var(--org-fg)"
                  : "var(--org-accent-fg)",
                border: question.answer_revealed ? "1px solid var(--org-border)" : "none",
              }}
            >
              {question.answer_revealed ? (
                <>
                  <EyeOff className="w-3.5 h-3.5" />
                  收起
                </>
              ) : (
                <>
                  <Eye className="w-3.5 h-3.5" />
                  完成 / 查看答案
                </>
              )}
            </button>
          )}
        </div>
      </div>

      <div className={`${fillHeight ? "flex-1 min-h-0 overflow-y-auto" : ""} px-5 py-4`}>
        {!question ? (
          <div className="text-xs" style={{ color: "var(--org-muted)" }}>
            请在练习题库中选择一道题目，此处会实时同步显示该题的解答与解析。
          </div>
        ) : question.answer_revealed ? (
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
        ) : (
          <div
            className="py-3 text-center text-xs leading-relaxed"
            style={{ color: "var(--org-muted)" }}
          >
            答案已隐藏，无需在网页强制作答；纸笔推导完毕后点击右上角「完成 / 查看答案」即可展开解析。
          </div>
        )}
      </div>
    </section>
  );
}

export function QuestionInteractivePanel({
  question,
  placement,
  onChangePlacement,
  compact = false,
  fillHeight = false,
}: QuestionPanelCommonProps) {
  const setDraggingDockPanel = useWorkspaceStore((s) => s.setDraggingDockPanel);
  const interactiveBlock = question?.blocks.find(
    (b) => b.type === "interactive" && b.content.trim()
  );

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
        title="可拖动此栏停靠到工作台右侧栏或题干右侧"
        className="min-h-[44px] px-3.5 py-2 border-b text-sm font-semibold flex flex-wrap items-center justify-between gap-2 shrink-0 select-none cursor-grab active:cursor-grabbing"
        style={{ background: "var(--org-surface-subtle)" }}
      >
        <span className="flex items-center gap-2 min-w-0">
          <GripVertical className="w-4 h-4 opacity-45 shrink-0" />
          <FileCode2
            className="w-4 h-4 shrink-0"
            style={{ color: "var(--org-accent)" }}
          />
          <span className="truncate">{compact ? "交互作答" : "交互作答区"}</span>
        </span>

        <div
          className="flex items-center gap-1.5 shrink-0"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <PlacementSelect value={placement} onChange={onChangePlacement} />
        </div>
      </div>

      <div className={fillHeight ? "flex-1 min-h-0 overflow-y-auto bg-white" : "bg-white"}>
        {!question ? (
          <div className="px-4 py-4 text-xs" style={{ color: "var(--org-muted)" }}>
            请在练习题库中选择一道交互题，此处会实时同步显示该题的交互画布。
          </div>
        ) : interactiveBlock ? (
          <AutoHeightIframe
            title={question.title}
            html={interactiveBlock.content}
            minHeight={fillHeight ? 320 : 260}
            maxHeight={3200}
          />
        ) : (
          <div className="px-4 py-4 text-xs" style={{ color: "var(--org-muted)" }}>
            当前题目无交互作答画布。
          </div>
        )}
      </div>
    </section>
  );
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
