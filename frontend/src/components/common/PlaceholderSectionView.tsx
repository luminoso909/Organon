import { useState } from "react";
import { FolderOpen, NotebookPen, User } from "lucide-react";
import { useCourseStore } from "@/stores/courseStore";

interface PlaceholderSectionViewProps {
  kind: "notes" | "private";
}

export function PlaceholderSectionView({ kind }: PlaceholderSectionViewProps) {
  const openLocalFolder = useCourseStore((s) => s.openLocalFolder);
  const [error, setError] = useState<string | null>(null);

  const isNotes = kind === "notes";
  const title = isNotes ? "笔记" : "个人";
  const folderType = isNotes ? "notes_root" : "private_root";
  const folderTitle = isNotes ? "打开笔记目录（notes）" : "打开个人目录（private）";
  const Icon = isNotes ? NotebookPen : User;

  const handleOpenFolder = async () => {
    setError(null);
    try {
      await openLocalFolder(folderType);
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-8">
      <div className="org-content-container space-y-6">
        {/* Header aligned with 学习 (CoursesView) */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <Icon className="w-5 h-5 shrink-0" style={{ color: "var(--org-accent)" }} />
            <h1 className="text-lg font-semibold">{title}</h1>
            <span
              className="text-xs font-mono px-2 py-0.5 rounded-full"
              style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
            >
              0
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleOpenFolder}
              title={folderTitle}
              className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer transition-colors hover:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface)" }}
            >
              <FolderOpen className="w-4 h-4" />
            </button>
          </div>
        </div>

        {error && (
          <div
            className="text-sm px-4 py-2.5 rounded-xl border"
            style={{
              background: "rgba(239, 68, 68, 0.08)",
              borderColor: "#FCA5A5",
              color: "#DC2626",
            }}
          >
            {error}
          </div>
        )}

        {/* Reserved empty canvas for future features */}
        <div
          className="rounded-2xl border min-h-[260px] flex items-center justify-center text-sm"
          style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
        >
          {isNotes ? "个人笔记空间（预留）" : "个人日记空间（预留）"}
        </div>
      </div>
    </div>
  );
}
