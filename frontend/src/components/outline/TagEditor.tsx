import { useState } from "react";
import { Plus, Tag, X } from "lucide-react";

interface TagEditorProps {
  tags: string[];
  onChange: (next: string[]) => void | Promise<void>;
  suggestions?: string[];
  placeholder?: string;
  compact?: boolean;
}

function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+/, "").trim();
}

export function TagEditor({
  tags,
  onChange,
  suggestions = [],
  placeholder = "输入标签后回车（支持用逗号一次添加多个，如：矩阵代数, 数学基础, 深度学习）",
  compact = false,
}: TagEditorProps) {
  const [input, setInput] = useState("");

  const addTags = (rawText: string) => {
    const pieces = rawText
      .split(/[,，;；\n]+/)
      .map(normalizeTag)
      .filter(Boolean);
    if (pieces.length === 0) return;

    const next = [...tags];
    let changed = false;
    for (const item of pieces) {
      if (!next.includes(item)) {
        next.push(item);
        changed = true;
      }
    }
    if (changed) {
      onChange(next);
    }
    setInput("");
  };

  const removeTag = (target: string) => {
    onChange(tags.filter((t) => t !== target));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === "," || e.key === "，") {
      e.preventDefault();
      addTags(input);
    } else if (e.key === "Backspace" && !input && tags.length > 0) {
      removeTag(tags[tags.length - 1]);
    }
  };

  const unusedSuggestions = suggestions.filter((s) => !tags.includes(s));

  return (
    <div className={compact ? "space-y-2" : "space-y-2.5"}>
      {/* Expandable Tag Cloud Container (reserves generous multi-row space for many tags) */}
      <div
        className={`rounded-lg border ${
          compact ? "p-2.5 min-h-[44px] max-h-32" : "p-3 min-h-[56px] max-h-48"
        } overflow-y-auto`}
        style={{ background: "var(--org-surface-subtle)" }}
      >
        {tags.length === 0 ? (
          <div className="text-xs py-1 flex items-center gap-1.5" style={{ color: "var(--org-muted)" }}>
            <Tag className="w-3.5 h-3.5 opacity-60 shrink-0" />
            <span>暂无标签，可在下方输入并添加，支持持续扩展大量标签。</span>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full border"
                style={{
                  background: "var(--org-accent-soft)",
                  borderColor: "var(--org-accent)",
                  color: "var(--org-accent)",
                }}
              >
                <span className="max-w-[200px] truncate">#{tag}</span>
                <button
                  type="button"
                  onClick={() => removeTag(tag)}
                  title={`移除标签 ${tag}`}
                  className="rounded-full p-0.5 hover:bg-black/10 cursor-pointer transition-colors"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Add Tag Input Bar */}
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className={`flex-1 min-w-0 rounded-lg border outline-none focus:border-[var(--org-accent)] ${
            compact ? "px-3 py-1.5 text-xs" : "px-3.5 py-2 text-sm"
          }`}
          style={{ background: "var(--org-surface-subtle)" }}
        />
        <button
          type="button"
          onClick={() => addTags(input)}
          disabled={!input.trim()}
          className={`inline-flex items-center gap-1 rounded-lg border font-medium cursor-pointer shrink-0 disabled:opacity-45 transition-colors hover:border-[var(--org-accent)] ${
            compact ? "px-2.5 py-1.5 text-xs" : "px-3.5 py-2 text-xs"
          }`}
          style={{ background: "var(--org-surface)", color: "var(--org-fg)" }}
        >
          <Plus className="w-3.5 h-3.5" />
          添加标签
        </button>
      </div>

      {/* Quick Reuse Suggestions from Other Courses */}
      {unusedSuggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5 max-h-24 overflow-y-auto">
          <span className="text-[11px] shrink-0" style={{ color: "var(--org-muted)" }}>
            已有标签：
          </span>
          {unusedSuggestions.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => addTags(tag)}
              className="text-xs px-2.5 py-0.5 rounded-full border cursor-pointer transition-colors hover:border-[var(--org-accent)]"
              style={{
                background: "var(--org-surface)",
                borderColor: "var(--org-border)",
                color: "var(--org-muted)",
              }}
            >
              + {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
