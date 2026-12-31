import type { ChapterDetail, Course } from "@/types/api";

export function triggerMarkdownDownload(filename: string, content: string): void {
  const safeName = filename.endsWith(".md") ? filename : `${filename}.md`;
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function escapeHtmlForPrint(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function triggerPdfPrint(title: string, markdown: string): void {
  const safeTitle = escapeHtmlForPrint(title.replace(/\.md$/i, ""));
  const bodyHtml = escapeHtmlForPrint(markdown)
    .replace(/^### (.+)$/gm, "<h3>$1</h3>")
    .replace(/^## (.+)$/gm, "<h2>$1</h2>")
    .replace(/^# (.+)$/gm, "<h1>$1</h1>")
    .replace(/^---$/gm, "<hr/>")
    .replace(/\n/g, "<br/>");
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument ?? iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    return;
  }
  doc.open();
  doc.write(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <style>
    @page { margin: 18mm; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      color: #1f2328;
      line-height: 1.7;
      font-size: 13px;
      white-space: normal;
      word-break: break-word;
    }
    h1 { font-size: 20px; border-bottom: 1px solid #d0d7de; padding-bottom: 6px; margin: 16px 0 10px; }
    h2 { font-size: 16px; margin: 16px 0 8px; }
    h3 { font-size: 14px; margin: 12px 0 6px; }
    hr { border: 0; border-top: 1px solid #d0d7de; margin: 14px 0; }
  </style>
</head>
<body>${bodyHtml}</body>
</html>`);
  doc.close();
  window.setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      window.setTimeout(() => {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      }, 1000);
    }
  }, 120);
}

export function formatChapterMarkdown(detail: ChapterDetail): string {
  const lines: string[] = [`# 第 ${detail.chapter_number} 章 · ${detail.title}`, ""];
  if (detail.summary_md?.trim()) {
    lines.push(detail.summary_md.trim(), "");
  }
  for (const block of detail.blocks ?? []) {
    if (block.short_title?.trim()) {
      lines.push(`## ${block.short_title.trim()}`, "");
    }
    if (block.block_type === "code") {
      const lang =
        typeof block.meta?.language === "string" ? block.meta.language.trim() : "";
      lines.push(`\`\`\`${lang}`, (block.content ?? "").trim(), "\`\`\`", "");
    } else if (block.block_type === "interactive") {
      lines.push(`> [交互组件] ${block.summary?.trim() || block.short_title || "HTML 交互演示"}`, "");
    } else if (block.content?.trim()) {
      lines.push(block.content.trim(), "");
    }
  }
  return lines.join("\n").trim() + "\n";
}

export function formatCourseMarkdown(course: Course, chapterDetails: ChapterDetail[]): string {
  const detailById = new Map(chapterDetails.map((d) => [d.id, d]));
  const lines: string[] = [`# ${course.title}`, ""];
  if (course.brief?.trim()) {
    lines.push(`> ${course.brief.trim()}`, "");
  }
  if (course.overview_md?.trim()) {
    lines.push("## 课程总体概述", "", course.overview_md.trim(), "");
  }
  if (course.chapters.length > 0) {
    lines.push("## 章节目录与内容", "");
    for (const ch of course.chapters) {
      const det = detailById.get(ch.id);
      if (det && det.blocks && det.blocks.length > 0) {
        lines.push("---", "", formatChapterMarkdown(det).trim(), "");
      } else {
        lines.push(`### 第 ${ch.chapter_number} 章 · ${ch.title}`, "");
        if (ch.summary_md?.trim()) {
          lines.push(ch.summary_md.trim(), "");
        }
      }
    }
  }
  return lines.join("\n").trim() + "\n";
}
