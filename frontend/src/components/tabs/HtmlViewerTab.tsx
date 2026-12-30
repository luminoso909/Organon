import { useCallback, useEffect, useState } from "react";
import { Code2, ExternalLink, Eye, FolderOpen, RefreshCw } from "lucide-react";
import { apiFetch } from "@/api/client";

interface HtmlViewerTabProps {
  courseId: string;
  chapterId?: string;
  filename: string;
}

export function HtmlViewerTab({ courseId, chapterId, filename }: HtmlViewerTabProps) {
  const [html, setHtml] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = chapterId ? `?chapter_id=${encodeURIComponent(chapterId)}` : "";
      const resp = await fetch(
        `/api/courses/${encodeURIComponent(courseId)}/html/${encodeURIComponent(filename)}${qs}`
      );
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      setHtml(await resp.text());
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, [courseId, chapterId, filename]);

  useEffect(() => {
    load();
  }, [load]);

  const handleOpenExternal = async () => {
    try {
      await apiFetch("/api/fs/open", {
        method: "POST",
        body: JSON.stringify({
          resource_type: "chapter_html",
          course_id: courseId,
          chapter_id: chapterId ?? null,
          filename,
        }),
      });
    } catch (err) {
      setError(String(err));
    }
  };

  const handleOpenChapterFolder = async () => {
    if (!chapterId) return;
    try {
      await apiFetch("/api/fs/open", {
        method: "POST",
        body: JSON.stringify({
          resource_type: "chapter",
          resource_id: chapterId,
        }),
      });
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div className="h-full flex flex-col">
      <div
        className="flex items-center justify-between px-4 py-2 border-b text-xs shrink-0 gap-2"
        style={{ background: "var(--org-surface-subtle)" }}
      >
        <div className="font-mono truncate" style={{ color: "var(--org-muted)" }}>
          {chapterId ? `chapters/${chapterId}/html/${filename}` : filename}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {chapterId && (
            <button
              type="button"
              onClick={handleOpenChapterFolder}
              title="打开该章节的本地文件夹"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border cursor-pointer hover:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface)" }}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              章节目录
            </button>
          )}
          <button
            type="button"
            onClick={handleOpenExternal}
            title="在系统浏览器中打开本地 HTML 文件（自动归档到对应章节目录）"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border cursor-pointer hover:border-[var(--org-accent)]"
            style={{ background: "var(--org-surface)" }}
          >
            <ExternalLink className="w-3.5 h-3.5" />
            外部打开
          </button>
          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border cursor-pointer"
            style={{ background: "var(--org-surface)" }}
          >
            {showSource ? <Eye className="w-3.5 h-3.5" /> : <Code2 className="w-3.5 h-3.5" />}
            {showSource ? "预览" : "源码"}
          </button>
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border cursor-pointer"
            style={{ background: "var(--org-surface)" }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            刷新
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 relative" style={{ background: "var(--org-surface)" }}>
        {loading && (
          <div className="p-6 text-xs" style={{ color: "var(--org-muted)" }}>
            加载 HTML 中...
          </div>
        )}
        {error && <div className="p-6 text-xs text-red-500">加载失败: {error}</div>}
        {!loading && !error && !showSource && (
          <iframe
            title={filename}
            srcDoc={html}
            sandbox="allow-scripts"
            className="w-full h-full border-0 bg-white"
          />
        )}
        {!loading && !error && showSource && (
          <pre
            className="w-full h-full overflow-auto p-4 text-xs font-mono m-0"
            style={{ background: "var(--org-surface)" }}
          >
            {html}
          </pre>
        )}
      </div>
    </div>
  );
}
