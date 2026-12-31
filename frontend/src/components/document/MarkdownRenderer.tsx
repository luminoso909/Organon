import React, { createContext, useContext, useMemo, useRef } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { ErrorBoundary } from "@/components/common/ErrorBoundary";
import type { IdeaAnnotation } from "@/types/api";

interface MarkdownRendererProps {
  content: string;
  ideas?: IdeaAnnotation[];
  onHoverIdea?: (idea: IdeaAnnotation, rect: DOMRect) => void;
  onLeaveIdea?: () => void;
  onClickRef?: (chapterId: string, blockId: string) => void;
  className?: string;
}

interface MarkdownCtxValue {
  source: string;
  offset?: number;
  end?: number;
  ideas: IdeaAnnotation[];
  onHoverIdeaRef: React.MutableRefObject<((idea: IdeaAnnotation, rect: DOMRect) => void) | undefined>;
  onLeaveIdeaRef: React.MutableRefObject<(() => void) | undefined>;
  onClickRefRef: React.MutableRefObject<((chapterId: string, blockId: string) => void) | undefined>;
}

const EMPTY_IDEAS: IdeaAnnotation[] = [];
const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS: [typeof rehypeKatex, { throwOnError: boolean; strict: string }][] = [
  [rehypeKatex, { throwOnError: false, strict: "ignore" }],
];

/**
 * Normalize display-math `$$` delimiters onto their own lines so `remark-math`
 * never treats `$$\begin{cases}` as a math-block meta string or misses `\end{cases}$$`.
 * Skips fenced code blocks (``` / ~~~).
 */
export function normalizeMathBlocks(markdown: string): string {
  if (!markdown || !markdown.includes("$$")) return markdown;
  const lines = markdown.split("\n");
  const out: string[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let inMathBlock = false;

  for (const line of lines) {
    const trimmed = line.trim();

    if (!inMathBlock) {
      const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!fenceChar) {
          fenceChar = marker[0];
          fenceLen = marker.length;
        } else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed === marker) {
          fenceChar = null;
          fenceLen = 0;
        }
        out.push(line);
        continue;
      }
      if (fenceChar) {
        out.push(line);
        continue;
      }

      if (trimmed === "$$") {
        inMathBlock = true;
        out.push(line);
        continue;
      }

      const singleLineMatch = line.match(/^(\s*)\$\$(.+?)\$\$(.*)$/);
      if (singleLineMatch) {
        const [, indent, body, trailing] = singleLineMatch;
        out.push(`${indent}$$`);
        out.push(`${indent}${body.trim()}`);
        out.push(`${indent}$$`);
        if (trailing.trim()) {
          out.push(trailing.trim());
        }
        continue;
      }

      const openMatch = line.match(/^(\s*)\$\$(.+)$/);
      if (openMatch) {
        const [, indent, rest] = openMatch;
        inMathBlock = true;
        out.push(`${indent}$$`);
        out.push(`${indent}${rest.trim()}`);
        continue;
      }

      out.push(line);
    } else {
      if (trimmed === "$$") {
        inMathBlock = false;
        out.push(line);
        continue;
      }

      const closeIdx = line.indexOf("$$");
      if (closeIdx !== -1) {
        const before = line.slice(0, closeIdx).trimEnd();
        const after = line.slice(closeIdx + 2).trim();
        if (before) out.push(before);
        out.push("$$");
        inMathBlock = false;
        if (after) out.push(after);
        continue;
      }

      out.push(line);
    }
  }

  return out.join("\n");
}

const MarkdownCtx = createContext<MarkdownCtxValue | null>(null);

function highlightIdeasOnly(
  text: string,
  ctx: MarkdownCtxValue | null
): React.ReactNode {
  if (!ctx) return text;
  const ideas = ctx.ideas;
  if (!ideas.length) return text;
  const quotes = ideas.filter((i) => i.quote_text && i.quote_text.trim().length >= 2);
  if (!quotes.length) return text;

  const segments: (string | { idea: IdeaAnnotation; text: string })[] = [];
  const hits = quotes.map(idea => {
    const needle = idea.quote_text.trim();
    const start = idea.anchor?.start_offset;
    const anchored = start != null && ctx.source.startsWith(needle, start);
    let idx = text.indexOf(needle);
    if (anchored && ctx.offset != null) {
      if (start < ctx.offset || start >= (ctx.end ?? ctx.source.length)) idx = -1;
      else {
        // Entities and escapes change rendered lengths. Match by occurrence within this node.
        const before = ctx.source.slice(ctx.offset, start).split(needle).length - 1;
        for (let n = 0; n < before && idx >= 0; n++) idx = text.indexOf(needle, idx + needle.length);
      }
    }
    return { idea, needle, idx };
  }).sort((a, b) => a.idx - b.idx);
  let cursor = 0;
  for (const { idea, needle, idx } of hits) {
    if (idx < cursor || !text.startsWith(needle, idx)) continue;
    if (idx > cursor) segments.push(text.slice(cursor, idx));
    segments.push({ idea, text: needle });
    cursor = idx + needle.length;
  }
  if (cursor < text.length) segments.push(text.slice(cursor));

  if (segments.length === 1 && typeof segments[0] === "string") return text;

  return segments.map((seg, i) =>
    typeof seg === "string" ? (
      <React.Fragment key={i}>{seg}</React.Fragment>
    ) : (
      <mark
        key={`${seg.idea.id}-${i}`}
        className="org-idea-mark"
        onMouseEnter={(e) => {
          ctx.onHoverIdeaRef.current?.(seg.idea, e.currentTarget.getBoundingClientRect());
        }}
        onMouseLeave={() => ctx.onLeaveIdeaRef.current?.()}
      >
        {seg.text}
      </mark>
    )
  );
}

function highlightTextNode(
  text: string,
  ctx: MarkdownCtxValue | null
): React.ReactNode {
  if (!ctx) return text;
  const onClickRef = ctx.onClickRefRef.current;

  // 1. Handle [[ref:chapterId:blockId|label]] anchors first (for Chat back-links).
  // Use a fresh local RegExp and NEVER recurse back into highlightTextNode so partial
  // streaming tokens like "[[ref:ch123" can never trigger infinite recursion.
  if (onClickRef && text.includes("[[ref:")) {
    const pattern = /\[\[ref:([^:\]]+):([^|\]]+)\|([^\]]+)\]\]/g;
    const parts: React.ReactNode[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parts.push(highlightIdeasOnly(text.slice(lastIndex, match.index), ctx));
      }
      const [, chId, blkId, label] = match;
      parts.push(
        <button
          key={`ref-${match.index}-${blkId}`}
          type="button"
          onClick={() => ctx.onClickRefRef.current?.(chId, blkId)}
          className="inline-flex items-center gap-1 mx-0.5 px-1.5 py-0.5 rounded text-[11px] font-medium align-baseline cursor-pointer transition-opacity hover:opacity-80"
          style={{
            background: "var(--org-accent-soft)",
            color: "var(--org-accent)",
            border: "1px solid var(--org-accent-ring)",
          }}
        >
          ↗ {label}
        </button>
      );
      lastIndex = match.index + match[0].length;
    }
    if (parts.length === 0) {
      return highlightIdeasOnly(text, ctx);
    }
    if (lastIndex < text.length) {
      parts.push(highlightIdeasOnly(text.slice(lastIndex), ctx));
    }
    return parts;
  }

  return highlightIdeasOnly(text, ctx);
}

function processChildren(
  children: React.ReactNode,
  ctx: MarkdownCtxValue | null,
  nodes: { position?: { start: { offset?: number }; end: { offset?: number } } }[] = []
): React.ReactNode {
  return React.Children.map(children, (child, index) => {
    if (typeof child === "string" && ctx) {
      const pos = nodes[index]?.position;
      return highlightTextNode(child, { ...ctx, offset: pos?.start.offset, end: pos?.end.offset });
    }
    return child;
  });
}

// Module-level stable wrappers so React NEVER unmounts DOM nodes on parent state updates
// (preserving native browser text selection highlight when floating toolbars appear!)
function makeStableTag(Tag: "p" | "li" | "blockquote" | "td" | "strong" | "em") {
  return function StableMarkdownTag({
    children,
    node,
    ...props
  }: React.HTMLAttributes<HTMLElement> & { node?: { children: Parameters<typeof processChildren>[2] } }) {
    const ctx = useContext(MarkdownCtx);
    const processed = processChildren(children, ctx, node?.children);
    return React.createElement(Tag, props, processed);
  };
}

const STABLE_COMPONENTS = {
  p: makeStableTag("p"),
  li: makeStableTag("li"),
  blockquote: makeStableTag("blockquote"),
  td: makeStableTag("td"),
  strong: makeStableTag("strong"),
  em: makeStableTag("em"),
};

function ideasSignature(ideas?: IdeaAnnotation[]): string {
  if (!ideas || ideas.length === 0) return "";
  return ideas.map((i) => `${i.id}:${i.quote_text}:${i.updated_at}`).join("|");
}

function MarkdownRendererInner({
  content,
  ideas = EMPTY_IDEAS,
  onHoverIdea,
  onLeaveIdea,
  onClickRef,
  className = "",
}: MarkdownRendererProps) {
  const onHoverIdeaRef = useRef(onHoverIdea);
  const onLeaveIdeaRef = useRef(onLeaveIdea);
  const onClickRefRef = useRef(onClickRef);
  onHoverIdeaRef.current = onHoverIdea;
  onLeaveIdeaRef.current = onLeaveIdea;
  onClickRefRef.current = onClickRef;

  const ctxValue = useMemo<MarkdownCtxValue>(
    () => ({
      ideas,
      source: content,
      onHoverIdeaRef,
      onLeaveIdeaRef,
      onClickRefRef,
    }),
    [ideas, content]
  );

  const normalizedContent = useMemo(
    () => normalizeMathBlocks(content),
    [content]
  );

  return (
    <ErrorBoundary compact fallbackTitle="Markdown 渲染异常，已安全隔离" resetKey={normalizedContent}>
      <MarkdownCtx.Provider value={ctxValue}>
        <div className={`org-prose ${className}`}>
          <ReactMarkdown
            remarkPlugins={REMARK_PLUGINS}
            rehypePlugins={REHYPE_PLUGINS}
            components={STABLE_COMPONENTS}
          >
            {normalizedContent}
          </ReactMarkdown>
        </div>
      </MarkdownCtx.Provider>
    </ErrorBoundary>
  );
}

export const MarkdownRenderer = React.memo(
  MarkdownRendererInner,
  (prev, next) =>
    prev.content === next.content &&
    prev.className === next.className &&
    Boolean(prev.onClickRef) === Boolean(next.onClickRef) &&
    ideasSignature(prev.ideas) === ideasSignature(next.ideas)
);
