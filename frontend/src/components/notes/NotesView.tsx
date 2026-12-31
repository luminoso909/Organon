import { useState } from "react";
import { FolderOpen, NotebookPen, Search } from "lucide-react";
import { AnnotationsPanel } from "@/components/annotations/AnnotationsPanel";
import { useCourseStore } from "@/stores/courseStore";

export function NotesView() {
  const courses = useCourseStore((s) => s.courses);
  const openLocalFolder = useCourseStore((s) => s.openLocalFolder);
  const [search, setSearch] = useState("");
  const [courseFilterId, setCourseFilterId] = useState("__all__");
  const [count, setCount] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const handleOpenFolder = async () => {
    setError(null);
    try {
      await openLocalFolder("notes_root");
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
            <NotebookPen className="w-5 h-5 shrink-0" style={{ color: "var(--org-accent)" }} />
            <h1 className="text-lg font-semibold">笔记</h1>
            <span
              className="text-xs font-mono px-2 py-0.5 rounded-full"
              style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
            >
              {count}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleOpenFolder}
              title="打开笔记目录（notes）"
              className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer transition-colors hover:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface)" }}
            >
              <FolderOpen className="w-4 h-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="text-xs px-3.5 py-2.5 rounded-xl border border-red-300 text-red-600 bg-red-50/70">
            {error}
          </div>
        )}

        {/* Search & Course Filter */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search
              className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: "var(--org-muted)" }}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索跨项目批注、引文与笔记..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border text-sm outline-none focus:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface)" }}
            />
          </div>

          {courses.length > 0 && (
            <select
              value={courseFilterId}
              onChange={(e) => setCourseFilterId(e.target.value)}
              className="px-3 py-2 rounded-lg border text-xs outline-none cursor-pointer"
              style={{ background: "var(--org-surface)" }}
            >
              <option value="__all__">全部学习项目</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Cross-Project Unified Anchor Annotations Aggregation */}
        <AnnotationsPanel
          mode="page"
          searchQuery={search}
          courseFilterId={courseFilterId}
          onCountChange={setCount}
        />
      </div>
    </div>
  );
}
