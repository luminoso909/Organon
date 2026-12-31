import katex from "katex";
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

function renderInlineMarkdownForPrint(text: string): string {
  const placeholders: string[] = [];
  const hold = (html: string): string => {
    const idx = placeholders.length;
    placeholders.push(html);
    return `\u0000HOLD${idx}\u0000`;
  };

  // Inline code first so `$` inside code is untouched
  let out = text.replace(/`([^`\n]+)`/g, (_, code: string) =>
    hold(`<code>${escapeHtmlForPrint(code)}</code>`)
  );

  // Inline LaTeX $...$
  out = out.replace(/\$([^$\n]+?)\$/g, (_, tex: string) => {
    try {
      return hold(katex.renderToString(tex.trim(), { displayMode: false, throwOnError: false }));
    } catch {
      return hold(`<code>${escapeHtmlForPrint(tex)}</code>`);
    }
  });

  out = escapeHtmlForPrint(out);
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");

  return out.replace(/\u0000HOLD(\d+)\u0000/g, (_, i: string) => placeholders[Number(i)] ?? "");
}

function renderMarkdownForPrint(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const html: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fence = line.startsWith("```");
    if (fence) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      html.push(`<pre><code>${escapeHtmlForPrint(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    // Display math block $$ ... $$
    if (line.trim().startsWith("$$")) {
      const trimmed = line.trim();
      if (trimmed.length > 4 && trimmed.endsWith("$$")) {
        const tex = trimmed.slice(2, -2).trim();
        html.push(
          `<div class="math-block">${katex.renderToString(tex, {
            displayMode: true,
            throwOnError: false,
          })}</div>`
        );
        i += 1;
        continue;
      }
      const mathLines: string[] = [trimmed.slice(2)];
      i += 1;
      while (i < lines.length && !lines[i].trim().endsWith("$$")) {
        mathLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) {
        mathLines.push(lines[i].trim().slice(0, -2));
        i += 1;
      }
      html.push(
        `<div class="math-block">${katex.renderToString(mathLines.join("\n").trim(), {
          displayMode: true,
          throwOnError: false,
        })}</div>`
      );
      continue;
    }

    // Markdown table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      const splitRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => renderInlineMarkdownForPrint(c.trim()));
      const headers = splitRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        bodyRows.push(splitRow(lines[i]));
        i += 1;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
        .join("")}</tbody>`;
      html.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Horizontal rule
    if (/^\s*---+\s*$/.test(line)) {
      html.push("<hr/>");
      i += 1;
      continue;
    }

    // Headings
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const lvl = heading[1].length;
      html.push(`<h${lvl}>${renderInlineMarkdownForPrint(heading[2])}</h${lvl}>`);
      i += 1;
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith("> ")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trimStart().startsWith("> ")) {
        quoteLines.push(lines[i].trimStart().slice(2));
        i += 1;
      }
      html.push(
        `<blockquote>${quoteLines.map((q) => renderInlineMarkdownForPrint(q)).join("<br/>")}</blockquote>`
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
        i += 1;
      }
      html.push(
        `<ul>${items.map((it) => `<li>${renderInlineMarkdownForPrint(it)}</li>`).join("")}</ul>`
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i += 1;
      }
      html.push(
        `<ol>${items.map((it) => `<li>${renderInlineMarkdownForPrint(it)}</li>`).join("")}</ol>`
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].startsWith("```") &&
      !lines[i].trim().startsWith("$$") &&
      !/^#{1,4}\s+/.test(lines[i]) &&
      !/^\s*---+\s*$/.test(lines[i]) &&
      !lines[i].trimStart().startsWith("> ") &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    if (!paraLines.length) paraLines.push(lines[i++]);
    html.push(`<p>${paraLines.map((p) => renderInlineMarkdownForPrint(p)).join("<br/>")}</p>`);
  }

  return html.join("\n");
}

function collectHostStylesForPrint(): string {
  const tags: string[] = [];
  for (const el of Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))) {
    if (el.tagName === "LINK") {
      const href = el.getAttribute("href");
      if (href) tags.push(`<link rel="stylesheet" href="${href}" />`);
    } else if (el.textContent && el.textContent.includes(".katex")) {
      tags.push(`<style>${el.textContent}</style>`);
    }
  }
  return tags.join("\n");
}

export function triggerPdfPrint(title: string, markdown: string): void {
  const safeTitle = escapeHtmlForPrint(title.replace(/\.md$/i, ""));
  const bodyHtml = renderMarkdownForPrint(markdown);
  const hostStyles = collectHostStylesForPrint();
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
  ${hostStyles}
  <style>
    @page { margin: 18mm; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      color: #1f2328;
      background: #ffffff;
      line-height: 1.7;
      font-size: 13px;
      white-space: normal;
      word-break: break-word;
    }
    h1 { font-size: 20px; border-bottom: 1px solid #d0d7de; padding-bottom: 6px; margin: 16px 0 10px; }
    h2 { font-size: 16px; margin: 16px 0 8px; }
    h3 { font-size: 14px; margin: 12px 0 6px; }
    h4 { font-size: 13px; margin: 10px 0 4px; }
    p { margin: 0 0 10px; }
    hr { border: 0; border-top: 1px solid #d0d7de; margin: 14px 0; }
    blockquote { border-left: 3px solid #d0d7de; margin: 10px 0; padding: 4px 12px; color: #57606a; }
    pre { background: #f6f8fa; border: 1px solid #d0d7de; border-radius: 6px; padding: 10px 12px; overflow-x: auto; font-size: 12px; line-height: 1.5; margin: 10px 0; white-space: pre-wrap; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 12px; background: #f6f8fa; padding: 1px 4px; border-radius: 4px; }
    pre code { background: transparent; padding: 0; }
    table { border-collapse: collapse; width: 100%; margin: 10px 0; font-size: 12px; }
    th, td { border: 1px solid #d0d7de; padding: 6px 8px; text-align: left; }
    th { background: #f6f8fa; font-weight: 600; }
    ul, ol { margin: 6px 0 10px; padding-left: 22px; }
    .math-block { margin: 12px 0; text-align: center; overflow-x: auto; }
  </style>
</head>
<body>${bodyHtml}</body>
</html>`);
  doc.close();
  const doPrint = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      window.setTimeout(() => {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      }, 1000);
    }
  };
  const fontsReady = (doc as Document & { fonts?: { ready?: Promise<unknown> } }).fonts?.ready;
  if (fontsReady) {
    fontsReady.then(() => window.setTimeout(doPrint, 120)).catch(() => window.setTimeout(doPrint, 200));
  } else {
    window.setTimeout(doPrint, 200);
  }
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
