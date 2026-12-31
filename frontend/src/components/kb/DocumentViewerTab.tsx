import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  FileText,
  FolderOpen,
  List,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { apiFetch } from "@/api/client";
import { MarkdownRenderer } from "@/components/document/MarkdownRenderer";
import { useCourseStore } from "@/stores/courseStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import type { TOCItem } from "@/types/api";

interface DocumentViewerTabProps {
  docId: string;
  source?: "kb" | "library";
}

interface KBDocumentContent {
  id: string;
  title: string;
  file_ext: string;
  parser_type: string;
  page_count: number;
  chunk_count: number;
  toc: TOCItem[];
  has_original_file: boolean;
  original_url: string | null;
  markdown: string;
}

interface PageSection {
  pageNumber: number;
  markdown: string;
}

function splitMarkdownPages(raw: string): PageSection[] {
  if (!raw.trim()) return [];
  const marker = /<!--\s*page:(\d+)\s*-->/g;
  const matches = Array.from(raw.matchAll(marker));
  if (matches.length === 0) {
    return [{ pageNumber: 1, markdown: raw }];
  }
  const sections: PageSection[] = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? raw.length) : raw.length;
    const body = raw.slice(start, end).trim();
    if (body) {
      sections.push({
        pageNumber: Number(m[1]) || i + 1,
        markdown: body,
      });
    }
  }
  return sections.length > 0 ? sections : [{ pageNumber: 1, markdown: raw }];
}

export function DocumentViewerTab({ docId, source = "kb" }: DocumentViewerTabProps) {
  const openLocalFolder = useCourseStore((s) => s.openLocalFolder);
  const openTab = useWorkspaceStore((s) => s.openTab);
  const [doc, setDoc] = useState<KBDocumentContent | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"pdf" | "markdown">("markdown");
  const [tocOpen, setTocOpen] = useState(true);
  const [activePage, setActivePage] = useState<number>(1);
  const [activeTocIdx, setActiveTocIdx] = useState<number | null>(null);
  const [pdfPageAnchor, setPdfPageAnchor] = useState<number | null>(null);
  const pageRefs = useRef<Record<number, HTMLElement | null>>({});
  const markdownScrollRef = useRef<HTMLDivElement | null>(null);
  const markdownScrollTopRef = useRef<number>(0);
  const lastPdfSyncedPageRef = useRef<number>(1);
  const pdfVisitedRef = useRef<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const endpoint =
      source === "library"
        ? `/api/library/items/${encodeURIComponent(docId)}/content`
        : `/api/kb/documents/${encodeURIComponent(docId)}/content`;
    apiFetch<KBDocumentContent>(endpoint)
      .then((data) => {
        if (cancelled) return;
        setDoc(data);
        const isPdf = data.file_ext === ".pdf" && data.has_original_file;
        setViewMode(isPdf ? "pdf" : "markdown");
        setTocOpen(data.toc.length > 0 && !isPdf);
        setActivePage(1);
        setActiveTocIdx(null);
        setPdfPageAnchor(null);
        markdownScrollTopRef.current = 0;
        lastPdfSyncedPageRef.current = 1;
        pdfVisitedRef.current = isPdf;
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [docId, source]);

  const sections = useMemo(() => splitMarkdownPages(doc?.markdown ?? ""), [doc?.markdown]);
  const isPdfCapable = doc?.file_ext === ".pdf" && Boolean(doc.has_original_file && doc.original_url);

  // Merge multiple TOC entries on the same PDF page into a single clean label per page
  const displayToc = useMemo<TOCItem[]>(() => {
    const raw = doc?.toc ?? [];
    if (raw.length === 0) return [];
    if (doc?.file_ext !== ".pdf") return raw;

    const merged: TOCItem[] = [];
    const byPage = new Map<number, TOCItem>();
    for (const item of raw) {
      const title = item.title.trim();
      if (title.length <= 1) continue;
      const existing = byPage.get(item.page);
      if (!existing) {
        const entry: TOCItem = { level: item.level, title, page: item.page };
        byPage.set(item.page, entry);
        merged.push(entry);
      } else if (!existing.title.includes(title)) {
        const sep = /^(chapter|part|section|\d+|第[\d一二三四五六七八九十百]+[章节回篇])/i.test(
          existing.title
        )
          ? " · "
          : " ";
        existing.title = `${existing.title}${sep}${title}`;
        existing.level = Math.min(existing.level, item.level);
      }
    }
    return merged;
  }, [doc?.toc, doc?.file_ext]);

  const handleBack = () => {
    if (source === "library") {
      openTab({ id: "library", kind: "library", title: "资料库" });
    } else {
      openTab({ id: "kb", kind: "kb", title: "知识库" });
    }
  };

  const formatLabel = useMemo(() => {
    const ext = (doc?.file_ext || "").replace(/^\./, "").toUpperCase();
    if (ext) return ext;
    return (doc?.parser_type || "DOC").toUpperCase();
  }, [doc?.file_ext, doc?.parser_type]);

  const scrollToMarkdownPage = (pageNum: number, forceInstant = false) => {
    const el = pageRefs.current[pageNum];
    const container = markdownScrollRef.current;
    if (!el) return;
    if (forceInstant || !container) {
      el.scrollIntoView({ behavior: "instant", block: "start" });
      return;
    }
    const dist = Math.abs(el.getBoundingClientRect().top - container.getBoundingClientRect().top);
    const behavior: ScrollBehavior = dist > container.clientHeight * 1.2 ? "instant" : "smooth";
    el.scrollIntoView({ behavior, block: "start" });
  };

  const handleJumpToPage = (pageNum: number, tocIdx?: number) => {
    setActivePage(pageNum);
    setActiveTocIdx(tocIdx ?? null);
    if (viewMode === "pdf") {
      setPdfPageAnchor(pageNum);
      lastPdfSyncedPageRef.current = pageNum;
      return;
    }
    scrollToMarkdownPage(pageNum);
  };

  const handleSwitchViewMode = (nextMode: "pdf" | "markdown") => {
    if (nextMode === viewMode) return;
    if (viewMode === "markdown" && markdownScrollRef.current) {
      markdownScrollTopRef.current = markdownScrollRef.current.scrollTop;
    }
    if (nextMode === "pdf") {
      pdfVisitedRef.current = true;
      // Sync PDF page only if user moved to a different page in parsed text
      if (activePage !== lastPdfSyncedPageRef.current) {
        setPdfPageAnchor(activePage);
        lastPdfSyncedPageRef.current = activePage;
      }
      setViewMode("pdf");
      return;
    }
    setViewMode("markdown");
    requestAnimationFrame(() => {
      if (activePage > 1 && pageRefs.current[activePage]) {
        scrollToMarkdownPage(activePage, true);
      } else if (markdownScrollRef.current && markdownScrollTopRef.current > 0) {
        markdownScrollRef.current.scrollTop = markdownScrollTopRef.current;
      }
    });
  };

  const handleMarkdownScroll = () => {
    const container = markdownScrollRef.current;
    if (!container || sections.length <= 1) return;
    markdownScrollTopRef.current = container.scrollTop;
    const containerTop = container.getBoundingClientRect().top + 48;
    let current = sections[0].pageNumber;
    for (const sec of sections) {
      const el = pageRefs.current[sec.pageNumber];
      if (!el) continue;
      if (el.getBoundingClientRect().top <= containerTop) {
        current = sec.pageNumber;
      } else {
        break;
      }
    }
    if (current !== activePage) {
      setActivePage(current);
      setActiveTocIdx(null);
    }
  };

  const resolvedActiveTocIdx = useMemo(() => {
    if (activeTocIdx !== null && activeTocIdx >= 0 && activeTocIdx < displayToc.length) {
      return activeTocIdx;
    }
    // Highlight only a single best-matching TOC entry (avoid multi-highlight when entries share a page)
    const exactIdx = displayToc.findIndex((item) => item.page === activePage);
    if (exactIdx !== -1) return exactIdx;
    let fallback = -1;
    for (let i = 0; i < displayToc.length; i++) {
      if (displayToc[i].page <= activePage) fallback = i;
      else break;
    }
    return fallback;
  }, [activeTocIdx, displayToc, activePage]);

  if (loading) {
    return (
      <div
        className="h-full flex items-center justify-center gap-2 text-sm"
        style={{ color: "var(--org-muted)" }}
      >
        <Loader2 className="w-4 h-4 animate-spin" />
        正在加载文档...
      </div>
    );
  }

  if (error || !doc) {
    return (
      <div className="h-full flex items-center justify-center p-6">
        <div
          className="rounded-xl border px-4 py-3 text-sm max-w-md"
          style={{
            background: "rgba(239, 68, 68, 0.08)",
            borderColor: "#FCA5A5",
            color: "#DC2626",
          }}
        >
          加载文档失败：{error || "文档不存在"}
        </div>
      </div>
    );
  }

  const pdfSrc = doc.original_url
    ? pdfPageAnchor
      ? `${doc.original_url}#page=${pdfPageAnchor}`
      : doc.original_url
    : "";

  return (
    <div className="h-full flex flex-col min-h-0" style={{ background: "var(--org-surface)" }}>
      {/* Top Reader Header (aligned with Course detail typography + compact icon actions) */}
      <div
        className="px-6 pt-5 pb-4 border-b flex flex-wrap items-center justify-between gap-3 shrink-0"
        style={{ background: "var(--org-bg)" }}
      >
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <button
            type="button"
            onClick={handleBack}
            title={source === "library" ? "返回资料库" : "返回知识库"}
            className="w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer transition-all hover:border-[var(--org-accent)] shrink-0"
            style={{ background: "var(--org-surface)", color: "var(--org-fg)" }}
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h1 className="text-xl font-semibold tracking-tight truncate max-w-[46ch]">
              {doc.title}
            </h1>
            <span
              className="text-xs font-mono px-2.5 py-0.5 rounded-full font-medium shrink-0"
              style={{
                background: "var(--org-accent-soft)",
                color: "var(--org-accent)",
              }}
            >
              {formatLabel}
            </span>
            <span
              className="text-xs px-2.5 py-0.5 rounded-full font-medium shrink-0"
              style={{
                background: "var(--org-surface-subtle)",
                color: "var(--org-muted)",
              }}
            >
              {doc.page_count} {doc.file_ext === ".pdf" ? "页" : "节"}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isPdfCapable && (
            <div
              className="inline-flex rounded-xl border p-0.5 text-xs h-9 items-center"
              style={{ background: "var(--org-surface)" }}
            >
              <button
                type="button"
                onClick={() => handleSwitchViewMode("pdf")}
                className="px-2.5 py-1 rounded-lg cursor-pointer transition-colors font-medium"
                style={{
                  background: viewMode === "pdf" ? "var(--org-accent-soft)" : "transparent",
                  color: viewMode === "pdf" ? "var(--org-accent)" : "var(--org-muted)",
                }}
              >
                原始 PDF
              </button>
              <button
                type="button"
                onClick={() => handleSwitchViewMode("markdown")}
                className="px-2.5 py-1 rounded-lg cursor-pointer transition-colors font-medium"
                style={{
                  background: viewMode === "markdown" ? "var(--org-accent-soft)" : "transparent",
                  color: viewMode === "markdown" ? "var(--org-accent)" : "var(--org-muted)",
                }}
              >
                解析文本
              </button>
            </div>
          )}

          {displayToc.length > 0 && (
            <button
              type="button"
              onClick={() => setTocOpen((v) => !v)}
              title={tocOpen ? "收起目录" : "展开目录"}
              className="w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer transition-all hover:border-[var(--org-accent)] shrink-0"
              style={{
                background: tocOpen ? "var(--org-accent-soft)" : "var(--org-surface)",
                borderColor: tocOpen ? "var(--org-accent)" : undefined,
                color: tocOpen ? "var(--org-accent)" : "var(--org-fg)",
              }}
            >
              {tocOpen ? (
                <PanelLeftClose className="w-4 h-4" />
              ) : (
                <PanelLeftOpen className="w-4 h-4" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (source === "library") {
                apiFetch(`/api/library/items/${encodeURIComponent(doc.id)}/open-folder`, {
                  method: "POST",
                }).catch(() => {});
              } else {
                openLocalFolder("kb", doc.id).catch(() => {});
              }
            }}
            title="打开本地文件目录"
            className="w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer transition-all hover:border-[var(--org-accent)] shrink-0"
            style={{ background: "var(--org-surface)", color: "var(--org-fg)" }}
          >
            <FolderOpen className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Reader Body */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {tocOpen && displayToc.length > 0 && (
          <aside
            className="w-64 border-r flex flex-col min-h-0 shrink-0"
            style={{ background: "var(--org-bg)" }}
          >
            <div
              className="px-3 py-2 border-b text-xs font-semibold flex items-center gap-1.5 shrink-0"
              style={{ color: "var(--org-muted)" }}
            >
              <List className="w-3.5 h-3.5" />
              目录 ({displayToc.length})
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-0.5">
              {displayToc.map((item, idx) => {
                const isActive = resolvedActiveTocIdx === idx;
                return (
                  <button
                    key={`${item.page}-${idx}`}
                    type="button"
                    onClick={() => handleJumpToPage(item.page, idx)}
                    style={{
                      paddingLeft: `${Math.min(3, Math.max(0, item.level - 1)) * 12 + 8}px`,
                      background: isActive ? "var(--org-accent-soft)" : "transparent",
                      color: isActive ? "var(--org-accent)" : "var(--org-fg)",
                    }}
                    className="w-full text-left pr-2 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 cursor-pointer hover:bg-[var(--org-hover)] transition-colors"
                  >
                    <span className="truncate">{item.title}</span>
                    <span
                      className="font-mono text-[10px] shrink-0"
                      style={{ color: "var(--org-muted)" }}
                    >
                      {item.page}
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>
        )}

        <div className="flex-1 min-w-0 min-h-0 overflow-hidden relative">
          {/* Keep raw PDF iframe mounted once visited so switching modes preserves exact PDF page/zoom */}
          {isPdfCapable && pdfSrc && (viewMode === "pdf" || pdfVisitedRef.current) && (
            <iframe
              key={pdfSrc}
              src={pdfSrc}
              title={doc.title}
              className={viewMode === "pdf" ? "w-full h-full border-0 bg-white" : "hidden"}
            />
          )}

          {viewMode === "markdown" &&
            (sections.length === 0 ? (
              <div
                className="h-full flex flex-col items-center justify-center gap-2 text-sm px-6 text-center"
                style={{ color: "var(--org-muted)" }}
              >
                <FileText className="w-8 h-8 opacity-40" />
                <p>该文档暂无可显示的解析文本。</p>
              </div>
            ) : (
              <div
                ref={markdownScrollRef}
                onScroll={handleMarkdownScroll}
                className="h-full overflow-y-auto px-8 py-6"
              >
                <div className="org-content-container space-y-6">
                  {sections.map((sec) => (
                    <section
                      key={sec.pageNumber}
                      ref={(el) => {
                        pageRefs.current[sec.pageNumber] = el;
                      }}
                      className="rounded-xl border px-6 py-5 space-y-3"
                      style={{ background: "var(--org-surface)" }}
                    >
                      {sections.length > 1 && (
                        <div
                          className="text-[11px] font-mono pb-2 border-b"
                          style={{ color: "var(--org-muted)" }}
                        >
                          {doc.file_ext === ".pdf" ? `第 ${sec.pageNumber} 页` : `第 ${sec.pageNumber} 节`}
                        </div>
                      )}
                      <MarkdownRenderer content={sec.markdown} />
                    </section>
                  ))}
                </div>
              </div>
            ))}
        </div>
      </div>
    </div>
  );
}
