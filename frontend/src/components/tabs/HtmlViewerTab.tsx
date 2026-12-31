import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Code2, ExternalLink, Eye, FolderOpen, RefreshCw } from "lucide-react";
import { apiFetch } from "@/api/client";
import {
  collectInteractiveThemePayload,
  injectInteractiveThemeBridge,
  INTERACTIVE_THEME_SYNC_MSG,
} from "@/lib/themeEngine";
import { useCourseStore } from "@/stores/courseStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";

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
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const appearance = useSettingsStore((s) => s.settings.appearance);
  const courses = useCourseStore((s) => s.courses);
  const openTab = useWorkspaceStore((s) => s.openTab);
  const closeTab = useWorkspaceStore((s) => s.closeTab);
  const activePrimaryTabId = useWorkspaceStore((s) => s.activePrimaryTabId);

  const handleBack = () => {
    if (chapterId) {
      const course = courses.find((c) => c.id === courseId);
      const ch = course?.chapters.find((c) => c.id === chapterId);
      openTab({
        id: `chapter:${chapterId}`,
        kind: "chapter",
        title: ch ? `${ch.chapter_number}. ${ch.title}` : "章节文档",
        courseId,
        chapterId,
      });
      return;
    }
    if (activePrimaryTabId) {
      closeTab(activePrimaryTabId, "primary");
    }
  };
  const themePayload = useMemo(
    () => collectInteractiveThemePayload(appearance),
    [appearance]
  );
  const initialThemeRef = useRef(themePayload);
  initialThemeRef.current = themePayload;
  const themedHtml = useMemo(
    () => (html ? injectInteractiveThemeBridge(html, initialThemeRef.current) : ""),
    [html]
  );

  const postThemeToIframe = useCallback(() => {
    try {
      iframeRef.current?.contentWindow?.postMessage(
        { type: INTERACTIVE_THEME_SYNC_MSG, ...themePayload },
        "*"
      );
    } catch {
      // ignore
    }
  }, [themePayload]);

  useEffect(() => {
    postThemeToIframe();
  }, [postThemeToIframe]);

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
        className="h-10 px-6 border-b flex items-center justify-between gap-4 shrink-0"
        style={{ background: "var(--org-surface)", borderColor: "var(--org-border)" }}
      >
        <button
          type="button"
          onClick={handleBack}
          title="返回章节"
          className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
          style={{ color: "var(--org-fg)" }}
        >
          <ArrowLeft className="w-3.5 h-3.5" />
        </button>

        <div className="flex items-center gap-1 shrink-0">
          {chapterId && (
            <>
              <button
                type="button"
                onClick={handleOpenChapterFolder}
                title="打开章节目录"
                className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
                style={{ color: "var(--org-fg)" }}
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
              <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
            </>
          )}
          <button
            type="button"
            onClick={handleOpenExternal}
            title="在系统浏览器中外部打开"
            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
            style={{ color: "var(--org-fg)" }}
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
          <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            title={showSource ? "切换预览" : "查看源码"}
            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
            style={{ color: "var(--org-fg)" }}
          >
            {showSource ? <Eye className="w-3.5 h-3.5" /> : <Code2 className="w-3.5 h-3.5" />}
          </button>
          <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
          <button
            type="button"
            onClick={load}
            title="刷新"
            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
            style={{ color: "var(--org-fg)" }}
          >
            <RefreshCw className="w-3.5 h-3.5" />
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
            ref={iframeRef}
            title={filename}
            srcDoc={themedHtml}
            onLoad={postThemeToIframe}
            sandbox="allow-scripts"
            className="w-full h-full border-0"
            style={{ background: "var(--org-surface)" }}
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
