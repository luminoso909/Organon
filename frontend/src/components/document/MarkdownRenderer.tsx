import React, { createContext, useContext, useMemo, useRef } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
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
  ideas: IdeaAnnotation[];
  onHoverIdeaRef: React.MutableRefObject<((idea: IdeaAnnotation, rect: DOMRect) => void) | undefined>;
  onLeaveIdeaRef: React.MutableRefObject<(() => void) | undefined>;
  onClickRefRef: React.MutableRefObject<((chapterId: string, blockId: string) => void) | undefined>;
}

const EMPTY_IDEAS: IdeaAnnotation[] = [];
const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [rehypeKatex];
const REF_PATTERN = /\[\[ref:([^:\]]+):([^|\]]+)\|([^\]]+)\]\]/g;

const MarkdownCtx = createContext<MarkdownCtxValue | null>(null);

function highlightTextNode(
  text: string,
  ctx: MarkdownCtxValue | null
): React.ReactNode {
  if (!ctx) return text;
  const onClickRef = ctx.onClickRefRef.current;

  // 1. Handle [[ref:chapterId:blockId|label]] anchors first (for Chat back-links)
  if (onClickRef && text.includes("[[ref:")) {
    const parts: React.ReactNode[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    REF_PATTERN.lastIndex = 0;
    while ((match = REF_PATTERN.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parts.push(highlightTextNode(text.slice(lastIndex, match.index), ctx));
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
    if (lastIndex < text.length) {
      parts.push(highlightTextNode(text.slice(lastIndex), ctx));
    }
    return parts;
  }

  // 2. Highlight anchored document idea quotes with dashed underline / light gray bg
  const ideas = ctx.ideas;
  if (!ideas.length) return text;
  const quotes = ideas.filter((i) => i.quote_text && i.quote_text.trim().length >= 2);
  if (!quotes.length) return text;

  let segments: (string | { idea: IdeaAnnotation; text: string })[] = [text];
  for (const idea of quotes) {
    const needle = idea.quote_text.trim();
    const nextSegments: typeof segments = [];
    for (const seg of segments) {
      if (typeof seg !== "string") {
        nextSegments.push(seg);
        continue;
      }
      const idx = seg.indexOf(needle);
      if (idx === -1) {
        nextSegments.push(seg);
      } else {
        if (idx > 0) nextSegments.push(seg.slice(0, idx));
        nextSegments.push({ idea, text: needle });
        if (idx + needle.length < seg.length) {
          nextSegments.push(seg.slice(idx + needle.length));
        }
      }
    }
    segments = nextSegments;
  }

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

function processChildren(
  children: React.ReactNode,
  ctx: MarkdownCtxValue | null
): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (typeof child === "string") {
      return highlightTextNode(child, ctx);
    }
    return child;
  });
}

// Module-level stable wrappers so React NEVER unmounts DOM nodes on parent state updates
// (preserving native browser text selection highlight when floating toolbars appear!)
function makeStableTag(Tag: "p" | "li" | "blockquote" | "td" | "strong" | "em") {
  return function StableMarkdownTag({
    children,
    ...props
  }: React.HTMLAttributes<HTMLElement>) {
    const ctx = useContext(MarkdownCtx);
    const processed = processChildren(children, ctx);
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
      onHoverIdeaRef,
      onLeaveIdeaRef,
      onClickRefRef,
    }),
    [ideas]
  );

  return (
    <MarkdownCtx.Provider value={ctxValue}>
      <div className={`org-prose ${className}`}>
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          rehypePlugins={REHYPE_PLUGINS}
          components={STABLE_COMPONENTS}
        >
          {content}
        </ReactMarkdown>
      </div>
    </MarkdownCtx.Provider>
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
