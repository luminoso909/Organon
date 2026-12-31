import { useEffect, useState } from "react";
import { Check, Code2, FileText, Sparkles, X } from "lucide-react";
import type { BlockType } from "@/types/api";

export interface ChapterBlockTypeOption {
  type: BlockType;
  label: string;
  description: string;
  icon: typeof FileText;
  defaultEnabled: boolean;
}

/**
 * Extensible block-type catalog for chapter generation.
 * Future block types (e.g. writing pad, quote card, whiteboard) can be added here directly.
 */
export const CHAPTER_BLOCK_TYPE_OPTIONS: ChapterBlockTypeOption[] = [
  {
    type: "markdown",
    label: "文档",
    description: "概念精讲、公式推导、对比分析与案例解析",
    icon: FileText,
    defaultEnabled: true,
  },
  {
    type: "code",
    label: "代码",
    description: "独立可运行的示例代码、算法实现或数值验证",
    icon: Code2,
    defaultEnabled: true,
  },
  {
    type: "interactive",
    label: "交互",
    description: "自包含 HTML5 交互实验与可视化演示组件",
    icon: Sparkles,
    defaultEnabled: true,
  },
];

interface ChapterGenerateModalProps {
  open: boolean;
  chapterNumber: number;
  chapterTitle: string;
  isRegenerate: boolean;
  recommendedBlockTypes?: BlockType[];
  onClose: () => void;
  onConfirm: (payload: { allowedBlockTypes: BlockType[]; instruction: string }) => void;
}

export function ChapterGenerateModal({
  open,
  chapterNumber,
  chapterTitle,
  isRegenerate,
  recommendedBlockTypes,
  onClose,
  onConfirm,
}: ChapterGenerateModalProps) {
  const [selectedTypes, setSelectedTypes] = useState<BlockType[]>(() =>
    recommendedBlockTypes && recommendedBlockTypes.length > 0
      ? recommendedBlockTypes
      : CHAPTER_BLOCK_TYPE_OPTIONS.filter((o) => o.defaultEnabled).map((o) => o.type)
  );
  const [instruction, setInstruction] = useState("");

  useEffect(() => {
    if (!open) return;
    if (recommendedBlockTypes && recommendedBlockTypes.length > 0) {
      setSelectedTypes(recommendedBlockTypes);
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, recommendedBlockTypes?.join(",")]);

  if (!open) return null;

  const toggleType = (type: BlockType) => {
    setSelectedTypes((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]
    );
  };

  const canSubmit = selectedTypes.length > 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    // Keep canonical catalog order
    const ordered = CHAPTER_BLOCK_TYPE_OPTIONS.map((o) => o.type).filter((t) =>
      selectedTypes.includes(t)
    );
    onConfirm({
      allowedBlockTypes: ordered,
      instruction: instruction.trim(),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/35 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-2xl border shadow-2xl overflow-hidden"
        style={{ background: "var(--org-surface)" }}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold flex items-center gap-2">
              <Sparkles className="w-4 h-4 shrink-0" style={{ color: "var(--org-accent)" }} />
              {isRegenerate ? "重新生成本章" : "开始生成本章"}
            </h2>
            <p className="text-xs mt-0.5 truncate" style={{ color: "var(--org-muted)" }}>
              第 {chapterNumber} 章 · {chapterTitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer hover:bg-[var(--org-hover)]"
            style={{ color: "var(--org-muted)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5 max-h-[70vh] overflow-y-auto">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium">
                选择本章使用的内容块
                {recommendedBlockTypes && recommendedBlockTypes.length > 0 && (
                  <span
                    className="ml-2 text-[11px] font-normal"
                    style={{ color: "var(--org-muted)" }}
                  >
                    已按规划预选，可自由增减
                  </span>
                )}
              </label>
              <span className="text-xs" style={{ color: "var(--org-muted)" }}>
                已选 {selectedTypes.length} / {CHAPTER_BLOCK_TYPE_OPTIONS.length}
              </span>
            </div>

            {/* Extensible multi-column grid for block types (scales cleanly as more block types are added) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {CHAPTER_BLOCK_TYPE_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const checked = selectedTypes.includes(opt.type);
                return (
                  <button
                    key={opt.type}
                    type="button"
                    onClick={() => toggleType(opt.type)}
                    className="text-left p-3.5 rounded-xl border transition-all cursor-pointer flex items-start gap-3"
                    style={{
                      background: checked ? "var(--org-accent-soft)" : "var(--org-bg)",
                      borderColor: checked ? "var(--org-accent)" : "var(--org-border)",
                    }}
                  >
                    <span
                      className="w-4 h-4 mt-0.5 rounded flex items-center justify-center border shrink-0 transition-colors"
                      style={{
                        background: checked ? "var(--org-accent)" : "transparent",
                        borderColor: checked ? "var(--org-accent)" : "var(--org-border-strong)",
                        color: "var(--org-accent-fg)",
                      }}
                    >
                      {checked && <Check className="w-3 h-3 stroke-[3]" />}
                    </span>
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 text-sm font-medium">
                        <Icon
                          className="w-3.5 h-3.5 shrink-0"
                          style={{ color: checked ? "var(--org-accent)" : "var(--org-muted)" }}
                        />
                        <span>{opt.label}</span>
                      </div>
                      <div
                        className="text-xs leading-relaxed"
                        style={{ color: "var(--org-muted)" }}
                      >
                        {opt.description}
                      </div>
                    </div>
                  </button>
                );
              })}

              {/* Reserved extensible slot for future block types */}
              <div
                className="p-3.5 rounded-xl border border-dashed flex items-center justify-center text-xs text-center select-none"
                style={{
                  borderColor: "var(--org-border)",
                  color: "var(--org-muted)",
                  background: "var(--org-surface-subtle)",
                }}
              >
                更多内容块类型敬请期待
              </div>
            </div>

            {!canSubmit && (
              <p className="text-xs text-red-500">请至少选择一种内容块类型。</p>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
              补充生成要求（可选）
            </label>
            <textarea
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              rows={2}
              placeholder="例如：侧重文本细读与案例对照，或重点推导某个定理..."
              className="w-full px-3 py-2 rounded-xl border text-sm outline-none resize-none focus:border-[var(--org-accent)]"
              style={{ background: "var(--org-bg)" }}
            />
          </div>
        </div>

        {/* Footer */}
        <div
          className="px-5 py-3.5 border-t flex items-center justify-end gap-2"
          style={{ background: "var(--org-bg)" }}
        >
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg border text-sm cursor-pointer hover:bg-[var(--org-hover)]"
            style={{ background: "var(--org-surface)" }}
          >
            取消
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className="px-4 py-1.5 rounded-lg text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed"
            style={{
              background: "var(--org-accent)",
              color: "var(--org-accent-fg)",
            }}
          >
            <Sparkles className="w-4 h-4" />
            {isRegenerate ? "确认重新生成" : "开始生成"}
          </button>
        </div>
      </form>
    </div>
  );
}
