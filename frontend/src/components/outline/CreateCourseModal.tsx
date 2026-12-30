import { useState } from "react";
import { FolderOpen, X } from "lucide-react";
import { TagEditor } from "@/components/outline/TagEditor";
import type { CourseDifficulty, KBCategory } from "@/types/api";

const DIFFICULTY_CHOICES: { value: CourseDifficulty; label: string }[] = [
  { value: "beginner", label: "入门" },
  { value: "intermediate", label: "进阶" },
  { value: "research", label: "研究" },
];

interface CreateCourseModalProps {
  open: boolean;
  kbCategories: KBCategory[];
  existingTags?: string[];
  onClose: () => void;
  onCreate: (payload: {
    title: string;
    brief: string;
    mounted_category_ids: string[];
    tags: string[];
    difficulty: CourseDifficulty;
  }) => Promise<void>;
}

export function CreateCourseModal({
  open,
  kbCategories,
  existingTags = [],
  onClose,
  onCreate,
}: CreateCourseModalProps) {
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [difficulty, setDifficulty] = useState<CourseDifficulty>("intermediate");
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const toggleCategory = (id: string) => {
    setSelectedCategories((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSubmitting(true);
    try {
      await onCreate({
        title: title.trim(),
        brief: brief.trim(),
        mounted_category_ids: selectedCategories,
        tags,
        difficulty,
      });
      setTitle("");
      setBrief("");
      setSelectedCategories([]);
      setTags([]);
      setDifficulty("intermediate");
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-xl max-h-[90vh] flex flex-col rounded-2xl border shadow-xl overflow-hidden"
        style={{ background: "var(--org-surface)" }}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <h2 className="text-base font-semibold">新建课程</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg cursor-pointer"
            style={{ color: "var(--org-muted)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-sm overflow-y-auto">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
              课程名称
            </span>
            <input
              required
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：Transformer 数学推导与系统实现 / 凸优化精读"
              className="w-full px-3.5 py-2.5 rounded-lg border text-sm outline-none focus:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface-subtle)" }}
            />
          </label>

          <div className="space-y-1.5">
            <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
              课程难度
            </span>
            <div className="grid grid-cols-3 gap-2">
              {DIFFICULTY_CHOICES.map((opt) => {
                const active = difficulty === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setDifficulty(opt.value)}
                    className="py-2 rounded-lg border text-sm font-medium cursor-pointer transition-colors"
                    style={{
                      background: active
                        ? "var(--org-accent-soft)"
                        : "var(--org-surface-subtle)",
                      borderColor: active ? "var(--org-accent)" : "var(--org-border)",
                      color: active ? "var(--org-accent)" : "var(--org-fg)",
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
              学习简述
            </span>
            <textarea
              rows={5}
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              placeholder="例如：重点推导 Attention、RoPE、FlashAttention 显存复杂度与矩阵分块，不按原书顺序，直击推导与核心代码..."
              className="w-full px-3.5 py-2.5 rounded-lg border text-sm leading-relaxed outline-none focus:border-[var(--org-accent)] resize-y"
              style={{ background: "var(--org-surface-subtle)" }}
            />
          </label>

          <div className="space-y-1.5">
            <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
              课程标签
            </span>
            <TagEditor
              tags={tags}
              onChange={setTags}
              suggestions={existingTags}
              compact
            />
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
              引用知识库类别
            </span>
            {kbCategories.length === 0 ? (
              <div
                className="text-xs p-3.5 rounded-lg border border-dashed"
                style={{ color: "var(--org-muted)" }}
              >
                暂无知识库类别，可先创建课程后再挂载
              </div>
            ) : (
              <div
                className="max-h-40 overflow-y-auto rounded-lg border divide-y"
                style={{ background: "var(--org-surface-subtle)" }}
              >
                {kbCategories.map((cat) => (
                  <label
                    key={cat.id}
                    className="flex items-center gap-2.5 px-3.5 py-2.5 text-sm cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={selectedCategories.includes(cat.id)}
                      onChange={() => toggleCategory(cat.id)}
                      className="w-4 h-4 accent-[var(--org-accent)]"
                    />
                    <FolderOpen className="w-4 h-4 opacity-70 shrink-0" />
                    <span className="truncate font-medium">{cat.name}</span>
                    <span
                      className="ml-auto font-mono text-xs"
                      style={{ color: "var(--org-muted)" }}
                    >
                      {cat.doc_count} 份资料
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>

        <div
          className="flex items-center justify-end gap-2.5 px-5 py-3.5 border-t"
          style={{ background: "var(--org-bg)" }}
        >
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border text-sm cursor-pointer"
            style={{ background: "var(--org-surface)" }}
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting || !title.trim()}
            className="px-4 py-2 rounded-lg text-sm font-medium cursor-pointer disabled:opacity-50"
            style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
          >
            {submitting ? "创建中..." : "创建课程"}
          </button>
        </div>
      </form>
    </div>
  );
}
