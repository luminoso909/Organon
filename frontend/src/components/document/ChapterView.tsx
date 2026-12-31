import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  Lightbulb,
  ListChecks,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from "lucide-react";
import { apiFetch, streamSSE } from "@/api/client";
import { AutoHeightIframe } from "@/components/common/AutoHeightIframe";
import { ExportMenuButton } from "@/components/common/ExportMenuButton";
import { ChapterGenerateModal } from "@/components/document/ChapterGenerateModal";
import { MarkdownRenderer } from "@/components/document/MarkdownRenderer";
import { GenerateQuestionsModal } from "@/components/problems/GenerateQuestionsModal";
import { dispatchTerminalCLITask, isTerminalCLIMode } from "@/lib/activeModel";
import {
  formatChapterMarkdown,
  triggerMarkdownDownload,
  triggerPdfPrint,
} from "@/lib/exportUtils";
import { highlightCodeToHtml } from "@/lib/shikiHighlighter";
import { alertAction, confirmAction } from "@/stores/confirmStore";
import { useCourseStore } from "@/stores/courseStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import type { BlockType, ChapterBlock, IdeaAnnotation } from "@/types/api";

interface ChapterViewProps {
  courseId: string;
  chapterId: string;
}

interface SelectionToolbarState {
  x: number;
  y: number;
  blockId: string;
  selectedText: string;
  prefix: string;
  suffix: string;
  startOffset: number;
  endOffset: number;
}

interface HoverPopoverState {
  idea: IdeaAnnotation;
  x: number;
  y: number;
}

const BLOCK_TYPE_META: Record<BlockType, { label: string; short: string }> = {
  markdown: { label: "文档", short: "文档" },
  interactive: { label: "交互", short: "交互" },
  code: { label: "代码", short: "代码" },
};

interface FlashRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Locate an exact quoted passage inside a rendered block element without mutating React's DOM.
 * Supports multi-node inline formatting and KaTeX spans via whitespace-normalized fallback.
 */
function findQuoteRangeInElement(rootEl: HTMLElement, quoteText: string): Range | null {
  const trimmed = quoteText.trim();
  if (!trimmed) return null;

  const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest(".katex-mathml, script, style, .org-quote-flash-layer, [data-block-header]")) {
        return NodeFilter.FILTER_REJECT;
      }
      return node.nodeValue ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });

  const rawChars: string[] = [];
  const rawMap: Array<{ node: Text; offset: number }> = [];
  const compactChars: string[] = [];
  const compactMap: Array<{ node: Text; offset: number }> = [];

  let current = walker.nextNode() as Text | null;
  while (current) {
    const val = current.nodeValue ?? "";
    for (let i = 0; i < val.length; i += 1) {
      const ch = val[i];
      rawChars.push(ch);
      rawMap.push({ node: current, offset: i });
      if (!/\s/.test(ch)) {
        compactChars.push(ch);
        compactMap.push({ node: current, offset: i });
      }
    }
    current = walker.nextNode() as Text | null;
  }

  const buildRange = (
    map: Array<{ node: Text; offset: number }>,
    startIdx: number,
    endExclusive: number
  ): Range | null => {
    if (startIdx < 0 || endExclusive <= startIdx || endExclusive > map.length) return null;
    const startEntry = map[startIdx];
    const endEntry = map[endExclusive - 1];
    try {
      const range = document.createRange();
      range.setStart(startEntry.node, startEntry.offset);
      range.setEnd(endEntry.node, endEntry.offset + 1);
      return range;
    } catch {
      return null;
    }
  };

  // 1. Exact raw substring match
  const rawText = rawChars.join("");
  const rawIdx = rawText.indexOf(trimmed);
  if (rawIdx >= 0) {
    return buildRange(rawMap, rawIdx, rawIdx + trimmed.length);
  }

  // 2. Whitespace-normalized match (handles line breaks / KaTeX spacing differences)
  const compactText = compactChars.join("");
  const compactQuote = trimmed.replace(/\s+/g, "");
  if (!compactQuote) return null;

  const compactIdx = compactText.indexOf(compactQuote);
  if (compactIdx >= 0) {
    return buildRange(compactMap, compactIdx, compactIdx + compactQuote.length);
  }

  // 3. Head + tail anchor match (handles inline formula text variations in the middle)
  if (compactQuote.length >= 16) {
    const headLen = Math.min(20, Math.floor(compactQuote.length / 2));
    const tailLen = Math.min(14, Math.floor(compactQuote.length / 3));
    const headIdx = compactText.indexOf(compactQuote.slice(0, headLen));
    if (headIdx >= 0) {
      const tailSearchFrom = headIdx + headLen;
      const tailIdx = compactText.indexOf(compactQuote.slice(-tailLen), tailSearchFrom);
      if (tailIdx >= 0 && tailIdx + tailLen - headIdx <= compactQuote.length * 2.5) {
        return buildRange(compactMap, headIdx, tailIdx + tailLen);
      }
      return buildRange(compactMap, headIdx, Math.min(compactMap.length, headIdx + headLen));
    }
  }

  // 4. Formula-resilient prose-segment anchor match (handles KaTeX MathML/LaTeX in selections)
  const proseSegments = trimmed
    .split(/[\s$\\\n\r{}^_]+/)
    .map((s) => s.replace(/[^\u4e00-\u9fffA-Za-z0-9，。、；：！？（）]/g, ""))
    .filter((s) => s.length >= 4);

  if (proseSegments.length > 0) {
    let firstHit = -1;
    let firstLen = 0;
    let lastEnd = -1;
    for (const seg of proseSegments) {
      const searchFrom = firstHit >= 0 ? firstHit : 0;
      const idx = compactText.indexOf(seg, searchFrom);
      if (idx < 0) continue;
      if (firstHit < 0) {
        firstHit = idx;
        firstLen = seg.length;
        lastEnd = idx + seg.length;
      } else if (idx + seg.length - firstHit <= Math.max(compactQuote.length * 2.5, 420)) {
        lastEnd = Math.max(lastEnd, idx + seg.length);
      }
    }
    if (firstHit >= 0) {
      return buildRange(compactMap, firstHit, Math.max(firstHit + firstLen, lastEnd));
    }
  }

  // 5. Short prefix fallback
  const prefixLen = Math.min(14, compactQuote.length);
  if (prefixLen >= 4) {
    const prefixIdx = compactText.indexOf(compactQuote.slice(0, prefixLen));
    if (prefixIdx >= 0) {
      return buildRange(compactMap, prefixIdx, prefixIdx + prefixLen);
    }
  }

  return null;
}

function mergeLineRects(rawRects: FlashRect[]): FlashRect[] {
  const valid = rawRects.filter((r) => r.width >= 1 && r.height >= 1);
  if (valid.length <= 1) return valid;
  const sorted = [...valid].sort((a, b) =>
    Math.abs(a.top - b.top) < 5 ? a.left - b.left : a.top - b.top
  );
  const merged: FlashRect[] = [];
  for (const r of sorted) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.top - r.top) < 6 &&
      Math.abs(prev.height - r.height) < 10 &&
      r.left <= prev.left + prev.width + 6
    ) {
      const right = Math.max(prev.left + prev.width, r.left + r.width);
      const bottom = Math.max(prev.top + prev.height, r.top + r.height);
      prev.left = Math.min(prev.left, r.left);
      prev.top = Math.min(prev.top, r.top);
      prev.width = right - prev.left;
      prev.height = bottom - prev.top;
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

const EMPTY_IDEAS_LIST: IdeaAnnotation[] = [];

export function ChapterView({ courseId, chapterId }: ChapterViewProps) {
  const detail = useCourseStore((s) => s.chaptersById[chapterId] ?? null);
  const courseIdeas = useCourseStore((s) => s.ideasByCourse[courseId] ?? EMPTY_IDEAS_LIST);
  const chapterJob = useCourseStore((s) => s.chapterJobsById[chapterId] ?? null);
  const activeQuizJob = useCourseStore((s) => s.quizJobsByChapter[chapterId] ?? null);
  const chapterQuestionCount = useCourseStore(
    (s) => s.questions.reduce((acc, q) => acc + (q.chapter_id === chapterId ? 1 : 0), 0)
  );
  const startChapterJob = useCourseStore((s) => s.startChapterJob);
  const loadChapter = useCourseStore((s) => s.loadChapter);
  const refreshChapterFromDisk = useCourseStore((s) => s.refreshChapterFromDisk);
  const refreshCourse = useCourseStore((s) => s.refreshCourse);
  const loadIdeas = useCourseStore((s) => s.loadIdeas);
  const createIdea = useCourseStore((s) => s.createIdea);
  const updateIdea = useCourseStore((s) => s.updateIdea);
  const deleteIdea = useCourseStore((s) => s.deleteIdea);

  const effectiveMode = useSettingsStore((s) => s.effectiveMode);
  const settings = useSettingsStore((s) => s.settings);
  const highlightedBlock = useWorkspaceStore((s) => s.highlightedBlock);
  const addChatReference = useWorkspaceStore((s) => s.addChatReference);
  const sendToTerminal = useWorkspaceStore((s) => s.sendToTerminal);
  const openTab = useWorkspaceStore((s) => s.openTab);

  const ideasByBlockId = useMemo(() => {
    const map: Record<string, IdeaAnnotation[]> = {};
    for (const idea of courseIdeas) {
      if (idea.source_type === "document" && idea.chapter_id === chapterId && idea.block_id) {
        (map[idea.block_id] ||= []).push(idea);
      }
    }
    return map;
  }, [courseIdeas, chapterId]);

  // Edit mode toggle (hides all editing controls when false)
  const [editMode, setEditMode] = useState(false);
  const [quizModalOpen, setQuizModalOpen] = useState(false);
  const [generateModalOpen, setGenerateModalOpen] = useState(false);
  const [refreshingDisk, setRefreshingDisk] = useState(false);

  useEffect(() => {
    if (activeQuizJob && activeQuizJob.status === "running" && !activeQuizJob.minimized) {
      setQuizModalOpen(true);
    }
  }, [activeQuizJob?.status, activeQuizJob?.minimized]);

  const handleManualRefreshChapter = async () => {
    setRefreshingDisk(true);
    setGenError(null);
    try {
      const res = await refreshChapterFromDisk(chapterId);
      setAuditMsg(res.message);
    } catch (err) {
      setGenError(String(err));
    } finally {
      setRefreshingDisk(false);
    }
  };

  const handleClearChapterContent = async () => {
    if (!detail || !detail.blocks.length || generating || clearingChapter) return;
    const ok = await confirmAction({
      title: `删除第 ${detail.chapter_number} 章已生成文档`,
      description:
        "确认删除本章已生成的全部正文块与交互文件？删除后本章将恢复为「未生成」状态，但章节大纲规划与左侧栏条目会完整保留。",
      confirmLabel: "确认删除",
      danger: true,
    });
    if (!ok) return;
    setClearingChapter(true);
    setGenError(null);
    setAuditMsg(null);
    try {
      await apiFetch(`/api/chapters/${encodeURIComponent(chapterId)}/content`, {
        method: "DELETE",
      });
      setEditMode(false);
      setEditingBlockId(null);
      setInsertSlotAfterOrd(null);
      setStreamingBlocks(null);
      setStreamingBlockId(null);
      await Promise.all([loadChapter(chapterId), refreshCourse(courseId)]);
      setAuditMsg("已删除本章已生成文档，章节已恢复为未生成状态。");
    } catch (err) {
      setGenError(String(err));
    } finally {
      setClearingChapter(false);
    }
  };

  const [cliGenerating, setCliGenerating] = useState(false);
  const [clearingChapter, setClearingChapter] = useState(false);
  const [localAuditMsg, setLocalAuditMsg] = useState<string | null>(null);
  const [localGenError, setLocalGenError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [localStreamingBlocks, setLocalStreamingBlocks] = useState<ChapterBlock[] | null>(null);
  const [localStreamingBlockId, setLocalStreamingBlockId] = useState<string | null>(null);

  const isBgChapterRunning = chapterJob?.status === "running";
  const generating = cliGenerating || isBgChapterRunning;
  const statusMsg = isBgChapterRunning ? chapterJob.statusMsg : null;
  const auditMsg = localAuditMsg || chapterJob?.auditMsg || null;
  const genError = localGenError || (chapterJob?.status === "error" ? chapterJob.error : null);
  const setAuditMsg = setLocalAuditMsg;
  const setGenError = setLocalGenError;
  const setStreamingBlocks = setLocalStreamingBlocks;
  const setStreamingBlockId = setLocalStreamingBlockId;
  const streamingBlocks = isBgChapterRunning
    ? chapterJob.streamingBlocks
    : localStreamingBlocks;
  const streamingBlockId = isBgChapterRunning
    ? chapterJob.streamingBlockId
    : localStreamingBlockId;

  // Edit-mode block controls
  const [regenBlockId, setRegenBlockId] = useState<string | null>(null);
  const [regenPromptFor, setRegenPromptFor] = useState<string | null>(null);
  const [regenInstruction, setRegenInstruction] = useState("");
  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);
  const [editBlockDraft, setEditBlockDraft] = useState<{
    short_title: string;
    summary: string;
    content: string;
    block_type: BlockType;
    language: string;
  } | null>(null);
  const [savingBlock, setSavingBlock] = useState(false);

  // Jupyter-style narrow insert bar
  const [insertSlotAfterOrd, setInsertSlotAfterOrd] = useState<number | null>(null);
  const [insertDraft, setInsertDraft] = useState<{
    short_title: string;
    prompt: string;
    block_type: BlockType;
  }>({ short_title: "", prompt: "", block_type: "markdown" });
  const [inserting, setInserting] = useState(false);

  // Right-side AGY-style block TOC active indicator
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);

  // Floating selection toolbar (appears directly above selected text, no right-click required)
  const [selectionBar, setSelectionBar] = useState<SelectionToolbarState | null>(null);
  const [ideaDraft, setIdeaDraft] = useState<{
    anchor: SelectionToolbarState;
    markdown: string;
  } | null>(null);

  // Hover popover for existing highlighted idea annotations
  const [hoverPopover, setHoverPopover] = useState<HoverPopoverState | null>(null);
  const [editingIdeaId, setEditingIdeaId] = useState<string | null>(null);
  const [editingIdeaMd, setEditingIdeaMd] = useState("");
  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const quoteFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHighlightedNonceRef = useRef<number>(0);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const blockRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [quoteFlashOverlay, setQuoteFlashOverlay] = useState<{
    blockId: string;
    rects: FlashRect[];
    nonce: number;
  } | null>(null);

  useEffect(() => {
    setLoadError(null);
    setEditMode(false);
    setEditingBlockId(null);
    setInsertSlotAfterOrd(null);
    loadChapter(chapterId).catch((err) => setLoadError(String(err)));
    loadIdeas(courseId).catch(() => {});
  }, [chapterId, courseId, loadChapter, loadIdeas]);

  useEffect(() => {
    const onMouseDown = () => {
      setSelectionBar(null);
    };
    window.addEventListener("mousedown", onMouseDown);
    return () => window.removeEventListener("mousedown", onMouseDown);
  }, []);

  const blocksToRender = streamingBlocks ?? detail?.blocks ?? [];

  // Track visible block for left-side TOC indicator via accurate ScrollSpy
  const blockIdsKey = blocksToRender.map((b) => b.id).join(",");
  useEffect(() => {
    const root = scrollContainerRef.current;
    if (!root || blocksToRender.length === 0) {
      setActiveBlockId(null);
      return;
    }

    // Default to highlighting the first block whenever opening/switching chapters
    setActiveBlockId(blocksToRender[0].id);

    let rafId: number | null = null;
    const updateActiveFromScroll = () => {
      rafId = null;
      const rootRect = root.getBoundingClientRect();
      const atBottom = root.scrollTop + root.clientHeight >= root.scrollHeight - 24;
      if (atBottom) {
        setActiveBlockId(blocksToRender[blocksToRender.length - 1].id);
        return;
      }
      const probeY = rootRect.top + Math.min(180, root.clientHeight * 0.28);
      let currentId = blocksToRender[0].id;
      for (const b of blocksToRender) {
        const el = blockRefs.current[b.id];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top <= probeY) {
          currentId = b.id;
        } else {
          break;
        }
      }
      setActiveBlockId((prev) => (prev === currentId ? prev : currentId));
    };

    const onScroll = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(updateActiveFromScroll);
      }
    };

    root.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      root.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [chapterId, blockIdsKey]);

  // Scroll & flash block (or exact quoted passage when quoteText is provided)
  const scrollToBlock = useCallback((blockId: string) => {
    const el = blockRefs.current[blockId];
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    el.classList.remove("org-block-flash");
    void el.offsetWidth;
    el.classList.add("org-block-flash");
    setActiveBlockId(blockId);
  }, []);

  useEffect(() => {
    if (!highlightedBlock || highlightedBlock.chapterId !== chapterId) return;
    if (highlightedBlock.nonce === lastHighlightedNonceRef.current) return;

    const el = blockRefs.current[highlightedBlock.blockId];
    if (!el) return;

    lastHighlightedNonceRef.current = highlightedBlock.nonce;
    setActiveBlockId(highlightedBlock.blockId);

    const quoteText = highlightedBlock.quoteText?.trim() ?? "";
    if (!quoteText) {
      scrollToBlock(highlightedBlock.blockId);
      return;
    }

    // Wait two frames so freshly mounted Markdown/KaTeX layout metrics have settled
    let cancelled = false;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        if (cancelled) return;
        const targetEl = blockRefs.current[highlightedBlock.blockId];
        if (!targetEl) return;

        const range = findQuoteRangeInElement(targetEl, quoteText);
        if (!range) {
          scrollToBlock(highlightedBlock.blockId);
          return;
        }

        const blockRect = targetEl.getBoundingClientRect();
        const rawRects: FlashRect[] = Array.from(range.getClientRects()).map((r) => ({
          left: r.left - blockRect.left - 2,
          top: r.top - blockRect.top - 1,
          width: r.width + 4,
          height: r.height + 2,
        }));
        const rects = mergeLineRects(rawRects);

        const rangeRect = range.getBoundingClientRect();
        const container = scrollContainerRef.current;
        if (container && (rangeRect.width > 0 || rangeRect.height > 0)) {
          const containerRect = container.getBoundingClientRect();
          const targetTop =
            container.scrollTop +
            (rangeRect.top - containerRect.top) -
            Math.max(80, container.clientHeight * 0.36);
          container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
        } else {
          targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
        }

        if (rects.length > 0) {
          setQuoteFlashOverlay({
            blockId: highlightedBlock.blockId,
            rects,
            nonce: highlightedBlock.nonce,
          });
          if (quoteFlashTimerRef.current) clearTimeout(quoteFlashTimerRef.current);
          quoteFlashTimerRef.current = setTimeout(() => {
            setQuoteFlashOverlay((cur) =>
              cur && cur.nonce === highlightedBlock.nonce ? null : cur
            );
          }, 3400);
        } else {
          scrollToBlock(highlightedBlock.blockId);
        }
      });
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [highlightedBlock, chapterId, detail?.blocks.length]);

  useEffect(() => {
    return () => {
      if (quoteFlashTimerRef.current) clearTimeout(quoteFlashTimerRef.current);
    };
  }, []);

  const handleGenerateChapter = () => {
    if (generating) return;
    setGenerateModalOpen(true);
  };

  const handleConfirmGenerateChapter = async ({
    allowedBlockTypes,
    instruction,
  }: {
    allowedBlockTypes: BlockType[];
    instruction: string;
  }) => {
    setGenerateModalOpen(false);
    setGenError(null);
    setAuditMsg(null);
    if (isTerminalCLIMode(settings)) {
      setCliGenerating(true);
      try {
        const res = await dispatchTerminalCLITask({
          task_kind: "chapter",
          course_id: courseId,
          chapter_id: chapterId,
          params: {
            instruction,
            allowed_block_types: allowedBlockTypes,
          },
        });
        setAuditMsg(
          `${res.summary}（${res.cli}）。可在右侧终端实时查看或接管，文件落盘后本章将自动热刷新。`
        );
      } catch (err) {
        setGenError(String(err));
      } finally {
        setCliGenerating(false);
      }
      return;
    }

    if (!detail) return;
    // Run chapter SSE generation in global courseStore so tab switching never interrupts or loses progress
    startChapterJob(detail, instruction, allowedBlockTypes);
  };

  const handleRegenerateBlock = async (
    blockId: string,
    instruction: string,
    targetBlockType?: BlockType
  ) => {
    setRegenPromptFor(null);
    setRegenInstruction("");
    setGenError(null);

    if (isTerminalCLIMode(settings)) {
      setRegenBlockId(blockId);
      try {
        const res = await dispatchTerminalCLITask({
          task_kind: "block_regen",
          course_id: courseId,
          chapter_id: chapterId,
          block_id: blockId,
          params: { instruction, block_type: targetBlockType ?? null },
        });
        setAuditMsg(
          `${res.summary}（${res.cli}）。可在右侧终端查看执行过程，落盘后本章自动热刷新。`
        );
      } catch (err) {
        setGenError(String(err));
      } finally {
        setRegenBlockId(null);
      }
      return;
    }

    setRegenBlockId(blockId);
    let currentBlocks = detail?.blocks ? [...detail.blocks] : [];
    setStreamingBlocks(currentBlocks);
    setStreamingBlockId(blockId);

    try {
      await streamSSE(
        `/api/blocks/${encodeURIComponent(blockId)}/regenerate`,
        { instruction, block_type: targetBlockType ?? null },
        (evt) => {
          const data = evt.data as Record<string, unknown>;
          if (evt.event === "block_start") {
            currentBlocks = currentBlocks.map((b) =>
              b.id === blockId
                ? {
                    ...b,
                    block_type: (data.block_type as BlockType) ?? b.block_type,
                    content: "",
                  }
                : b
            );
            setStreamingBlocks([...currentBlocks]);
          } else if (evt.event === "block_delta") {
            const delta = String(data.delta ?? "");
            currentBlocks = currentBlocks.map((b) =>
              b.id === blockId ? { ...b, content: b.content + delta } : b
            );
            setStreamingBlocks([...currentBlocks]);
          } else if (evt.event === "block_saved") {
            const saved = data as unknown as ChapterBlock;
            currentBlocks = currentBlocks.map((b) => (b.id === blockId ? saved : b));
            setStreamingBlocks([...currentBlocks]);
          } else if (evt.event === "error") {
            setGenError(String(data.message ?? "块重生成失败"));
          } else if (evt.event === "done") {
            loadChapter(chapterId).catch(() => {});
            refreshCourse(courseId).catch(() => {});
          }
        }
      );
    } catch (err) {
      setGenError(String(err));
    } finally {
      setRegenBlockId(null);
      setStreamingBlockId(null);
      setStreamingBlocks(null);
    }
  };

  const handleChangeBlockType = async (block: ChapterBlock, nextType: BlockType) => {
    if (nextType === block.block_type) return;
    setGenError(null);
    try {
      await apiFetch(`/api/blocks/${encodeURIComponent(block.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ block_type: nextType }),
      });
      await Promise.all([loadChapter(chapterId), refreshCourse(courseId)]);
    } catch (err) {
      setGenError(String(err));
    }
  };

  const handleStartEditBlock = (block: ChapterBlock) => {
    setEditingBlockId(block.id);
    setEditBlockDraft({
      short_title: block.short_title || String(block.meta?.title ?? ""),
      summary: block.summary || String(block.meta?.summary ?? ""),
      content: block.content,
      block_type: block.block_type,
      language: String(block.meta?.language ?? "python"),
    });
  };

  const handleSaveEditBlock = async () => {
    if (!editingBlockId || !editBlockDraft) return;
    setSavingBlock(true);
    setGenError(null);
    try {
      await apiFetch(`/api/blocks/${encodeURIComponent(editingBlockId)}`, {
        method: "PATCH",
        body: JSON.stringify(editBlockDraft),
      });
      setEditingBlockId(null);
      setEditBlockDraft(null);
      await Promise.all([loadChapter(chapterId), refreshCourse(courseId)]);
    } catch (err) {
      setGenError(String(err));
    } finally {
      setSavingBlock(false);
    }
  };

  const handleDeleteBlock = async (blockId: string) => {
    const target = blocksToRender.find((b) => b.id === blockId);
    const label = target?.short_title || "该内容块";
    const ok = await confirmAction({
      title: "删除章节内容块",
      description: `确认永久删除「${label}」？该块内容（及关联交互 HTML）将被移除且不可撤销。`,
      confirmLabel: "确认删除此块",
      danger: true,
    });
    if (!ok) return;
    setGenError(null);
    try {
      await apiFetch(`/api/blocks/${encodeURIComponent(blockId)}`, {
        method: "DELETE",
      });
      if (editingBlockId === blockId) {
        setEditingBlockId(null);
        setEditBlockDraft(null);
      }
      await Promise.all([loadChapter(chapterId), refreshCourse(courseId)]);
    } catch (err) {
      setGenError(String(err));
    }
  };

  const handleInsertBlock = async (afterOrd: number, mode: "ai" | "manual") => {
    if (mode === "ai" && !insertDraft.prompt.trim() && !insertDraft.short_title.trim()) {
      setGenError("请先填写希望生成的内容描述");
      return;
    }
    if (mode === "ai" && isTerminalCLIMode(settings)) {
      setInserting(true);
      setGenError(null);
      try {
        const res = await dispatchTerminalCLITask({
          task_kind: "block_insert",
          course_id: courseId,
          chapter_id: chapterId,
          params: {
            after_ord: afterOrd,
            block_type: insertDraft.block_type,
            short_title: insertDraft.short_title.trim(),
            prompt: insertDraft.prompt.trim(),
          },
        });
        setInsertSlotAfterOrd(null);
        setInsertDraft({ short_title: "", prompt: "", block_type: "markdown" });
        setAuditMsg(
          `${res.summary}（${res.cli}）。可在右侧终端查看执行过程，落盘后本章自动热刷新。`
        );
      } catch (err) {
        setGenError(String(err));
      } finally {
        setInserting(false);
      }
      return;
    }

    setInserting(true);
    setGenError(null);
    const targetAfter = afterOrd;
    const baseBlocks = detail?.blocks ? [...detail.blocks] : [];
    const insertIdx = Math.max(0, Math.min(targetAfter + 1, baseBlocks.length));
    let working = [...baseBlocks];

    try {
      await streamSSE(
        `/api/chapters/${encodeURIComponent(chapterId)}/blocks/insert`,
        {
          after_ord: targetAfter,
          block_type: insertDraft.block_type,
          short_title: insertDraft.short_title.trim(),
          prompt: insertDraft.prompt.trim(),
          mode,
        },
        (evt) => {
          const data = evt.data as Record<string, unknown>;
          if (evt.event === "block_start") {
            const bid = String(data.id);
            setStreamingBlockId(bid);
            const incoming: ChapterBlock = {
              id: bid,
              chapter_id: chapterId,
              ord: insertIdx,
              block_type: (data.block_type as BlockType) ?? insertDraft.block_type,
              short_title: String(data.short_title ?? "新内容块"),
              summary: String(data.summary ?? ""),
              content: "",
              meta: (data.meta as Record<string, unknown>) ?? {},
              updated_at: new Date().toISOString(),
            };
            working = [
              ...baseBlocks.slice(0, insertIdx),
              incoming,
              ...baseBlocks.slice(insertIdx),
            ];
            setStreamingBlocks([...working]);
          } else if (evt.event === "block_delta") {
            const bid = String(data.id);
            const delta = String(data.delta ?? "");
            working = working.map((b) =>
              b.id === bid ? { ...b, content: b.content + delta } : b
            );
            setStreamingBlocks([...working]);
          } else if (evt.event === "block_saved") {
            const saved = data as unknown as ChapterBlock;
            working = working.map((b) => (b.id === saved.id ? saved : b));
            setStreamingBlocks([...working]);
          } else if (evt.event === "error") {
            setGenError(String(data.message ?? "插入新块失败"));
          } else if (evt.event === "done") {
            setInsertSlotAfterOrd(null);
            setInsertDraft({ short_title: "", prompt: "", block_type: "markdown" });
            loadChapter(chapterId).catch(() => {});
            refreshCourse(courseId).catch(() => {});
          }
        }
      );
    } catch (err) {
      setGenError(String(err));
    } finally {
      setInserting(false);
      setStreamingBlockId(null);
      setStreamingBlocks(null);
    }
  };

  // Show floating 3-item toolbar directly above text selection (no right-click needed)
  const handleBlockMouseUp = (block: ChapterBlock) => {
    if (editingBlockId === block.id) return;
    const sel = window.getSelection();
    const selectedText = sel ? sel.toString().trim() : "";
    if (!selectedText || !sel || sel.rangeCount === 0) {
      setSelectionBar(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) return;

    const idx = block.content.indexOf(selectedText);
    const startOffset = idx >= 0 ? idx : 0;
    const endOffset = idx >= 0 ? idx + selectedText.length : selectedText.length;
    const prefix = idx > 0 ? block.content.slice(Math.max(0, idx - 24), idx) : "";
    const suffix =
      idx >= 0 ? block.content.slice(endOffset, Math.min(block.content.length, endOffset + 24)) : "";

    const barWidth = 228;
    const x = Math.max(
      16,
      Math.min(rect.left + rect.width / 2 - barWidth / 2, window.innerWidth - barWidth - 16)
    );
    const y = rect.top > 60 ? rect.top - 48 : rect.bottom + 10;

    setSelectionBar({
      x,
      y,
      blockId: block.id,
      selectedText,
      prefix,
      suffix,
      startOffset,
      endOffset,
    });
  };

  const handleSaveNewIdea = async () => {
    if (!ideaDraft || !ideaDraft.markdown.trim()) return;
    const a = ideaDraft.anchor;
    await createIdea(courseId, {
      source_type: "document",
      chapter_id: chapterId,
      block_id: a.blockId,
      anchor: {
        chapter_id: chapterId,
        block_id: a.blockId,
        exact_quote: a.selectedText,
        prefix: a.prefix,
        suffix: a.suffix,
        start_offset: a.startOffset,
        end_offset: a.endOffset,
      },
      quote_text: a.selectedText,
      content_md: ideaDraft.markdown.trim(),
    });
    setIdeaDraft(null);
  };

  const scheduleClosePopover = () => {
    if (editingIdeaId) return;
    if (hoverCloseTimer.current) clearTimeout(hoverCloseTimer.current);
    hoverCloseTimer.current = setTimeout(() => setHoverPopover(null), 220);
  };

  const cancelClosePopover = () => {
    if (hoverCloseTimer.current) clearTimeout(hoverCloseTimer.current);
  };

  const activeCodeTheme =
    effectiveMode === "dark"
      ? settings.appearance.code_theme_dark
      : settings.appearance.code_theme_light;

  if (loadError) {
    return (
      <div className="p-8 max-w-2xl mx-auto">
        <div className="rounded-xl border border-red-300 bg-red-50/70 text-red-600 p-4 text-sm space-y-1">
          <div className="font-semibold">无法打开该章节</div>
          <div>{loadError}</div>
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="p-8 text-sm" style={{ color: "var(--org-muted)" }}>
        加载章节中...
      </div>
    );
  }

  const renderInsertStrip = (afterOrd: number) => {
    if (!editMode) return null;
    const isOpen = insertSlotAfterOrd === afterOrd;
    return (
      <div key={`insert-slot-${afterOrd}`} className="py-1">
        {!isOpen ? (
          <button
            type="button"
            onClick={() => {
              setInsertSlotAfterOrd(afterOrd);
              setInsertDraft({ short_title: "", prompt: "", block_type: "markdown" });
            }}
            className="group w-full h-6 flex items-center justify-center gap-2 cursor-pointer"
            title="在此位置插入新块"
          >
            <span
              className="flex-1 h-px transition-colors group-hover:bg-[var(--org-accent)]"
              style={{ background: "var(--org-border)" }}
            />
            <span
              className="inline-flex items-center gap-1 px-3 py-0.5 rounded-full border text-[11px] font-medium opacity-55 group-hover:opacity-100 transition-all"
              style={{
                background: "var(--org-surface)",
                borderColor: "var(--org-border-strong)",
                color: "var(--org-muted)",
              }}
            >
              <Plus className="w-3 h-3" />
              插入块
            </span>
            <span
              className="flex-1 h-px transition-colors group-hover:bg-[var(--org-accent)]"
              style={{ background: "var(--org-border)" }}
            />
          </button>
        ) : (
          <div
            className="rounded-xl border p-4 space-y-3 shadow-xs"
            style={{ background: "var(--org-surface)", borderColor: "var(--org-accent-ring)" }}
          >
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold" style={{ color: "var(--org-accent)" }}>
                插入新内容块
              </span>
              <button
                type="button"
                onClick={() => setInsertSlotAfterOrd(null)}
                className="p-1 rounded cursor-pointer"
                style={{ color: "var(--org-muted)" }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <input
              value={insertDraft.short_title}
              onChange={(e) => setInsertDraft((d) => ({ ...d, short_title: e.target.value }))}
              placeholder="精简标题"
              className="w-full px-3 py-2 rounded-lg border text-sm outline-none focus:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface-subtle)" }}
            />

            <textarea
              autoFocus
              rows={3}
              value={insertDraft.prompt}
              onChange={(e) => setInsertDraft((d) => ({ ...d, prompt: e.target.value }))}
              placeholder="填写希望在这个块中生成或编写的内容..."
              className="w-full px-3 py-2 rounded-lg border text-sm leading-relaxed outline-none focus:border-[var(--org-accent)] resize-y"
              style={{ background: "var(--org-surface-subtle)" }}
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Block type choice below textarea */}
              <div className="inline-flex items-center gap-1.5">
                <span className="text-xs" style={{ color: "var(--org-muted)" }}>
                  块类型：
                </span>
                {(["markdown", "interactive", "code"] as BlockType[]).map((bt) => {
                  const active = insertDraft.block_type === bt;
                  return (
                    <button
                      key={bt}
                      type="button"
                      onClick={() => setInsertDraft((d) => ({ ...d, block_type: bt }))}
                      className="px-3 py-1 rounded-lg border text-xs font-medium cursor-pointer transition-colors"
                      style={{
                        background: active ? "var(--org-accent-soft)" : "var(--org-surface-subtle)",
                        borderColor: active ? "var(--org-accent)" : "var(--org-border)",
                        color: active ? "var(--org-accent)" : "var(--org-fg)",
                      }}
                    >
                      {BLOCK_TYPE_META[bt].label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={inserting}
                  onClick={() => handleInsertBlock(afterOrd, "manual")}
                  className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer"
                  style={{ background: "var(--org-surface-subtle)" }}
                >
                  直接插入手动编辑
                </button>
                <button
                  type="button"
                  disabled={inserting}
                  onClick={() => handleInsertBlock(afterOrd, "ai")}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
                  style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                >
                  {inserting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  {inserting ? "生成中..." : "AI 生成并插入"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="h-full relative overflow-hidden">
      <div ref={scrollContainerRef} className="h-full overflow-y-auto px-10 py-6">
        <div className="org-content-container space-y-5 pb-24">
          {/* Chapter Header with Minimalist Icon-Only Buttons (full-width title below so narrow panes never squish title) */}
          <header className="border-b pb-4 space-y-2.5">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-mono" style={{ color: "var(--org-accent)" }}>
                  Chapter {detail.chapter_number}
                </div>

                {/* Strictly icon-only compact controls: Refresh · Questions · Edit Mode · Regenerate */}
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleManualRefreshChapter}
                    disabled={refreshingDisk}
                    title="刷新"
                    className="w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer transition-all hover:border-[var(--org-accent)] disabled:opacity-60"
                    style={{
                      background: "var(--org-surface)",
                      borderColor: "var(--org-border)",
                      color: "var(--org-fg)",
                    }}
                  >
                    <RefreshCw className={`w-4 h-4 ${refreshingDisk ? "animate-spin" : ""}`} />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (activeQuizJob?.status === "running") {
                        setQuizModalOpen(true);
                        return;
                      }
                      if (chapterQuestionCount > 0) {
                        openTab({
                          id: `problems:chapter:${detail.id}`,
                          kind: "problems",
                          title: `Ch.${detail.chapter_number} 题库`,
                          courseId: detail.course_id,
                          chapterId: detail.id,
                        });
                        return;
                      }
                      if (!detail.blocks || detail.blocks.length === 0) {
                        void alertAction({
                          title: "请先生成本章文档",
                          description:
                            "生成练习题必须以本章已生成的正文文档作为参考依据。请先点击「开始生成本章」完成正文后再生成习题。",
                        });
                        return;
                      }
                      setQuizModalOpen(true);
                    }}
                    title={
                      activeQuizJob?.status === "running"
                        ? "查看生成进度"
                        : chapterQuestionCount > 0
                        ? "本章题库"
                        : "生成习题"
                    }
                    className="relative w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer transition-all hover:border-[var(--org-accent)]"
                    style={{
                      background: "var(--org-surface)",
                      borderColor:
                        activeQuizJob?.status === "running"
                          ? "var(--org-accent)"
                          : "var(--org-border)",
                      color: "var(--org-fg)",
                    }}
                  >
                    {activeQuizJob?.status === "running" ? (
                      <Loader2
                        className="w-4 h-4 animate-spin"
                        style={{ color: "var(--org-accent)" }}
                      />
                    ) : (
                      <ListChecks className="w-4 h-4" />
                    )}
                    {chapterQuestionCount > 0 && (
                      <span
                        className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-mono font-semibold flex items-center justify-center"
                        style={{
                          background: "var(--org-accent)",
                          color: "var(--org-accent-fg)",
                        }}
                      >
                        {chapterQuestionCount}
                      </span>
                    )}
                  </button>

                  <ExportMenuButton
                    onExportMarkdown={() => {
                      const md = formatChapterMarkdown(detail);
                      triggerMarkdownDownload(
                        `Ch${detail.chapter_number}-${detail.title}.md`,
                        md
                      );
                    }}
                    onExportPdf={() => {
                      const md = formatChapterMarkdown(detail);
                      triggerPdfPrint(`第 ${detail.chapter_number} 章 · ${detail.title}`, md);
                    }}
                  />

                  <button
                    type="button"
                    onClick={() => {
                      setEditMode((v) => !v);
                      setEditingBlockId(null);
                      setInsertSlotAfterOrd(null);
                      setRegenPromptFor(null);
                    }}
                    title={editMode ? "退出编辑" : "编辑模式"}
                    className="w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer transition-all hover:border-[var(--org-accent)]"
                    style={{
                      background: editMode ? "var(--org-accent)" : "var(--org-surface)",
                      borderColor: editMode ? "var(--org-accent)" : "var(--org-border)",
                      color: editMode ? "var(--org-accent-fg)" : "var(--org-fg)",
                    }}
                  >
                    {editMode ? <Check className="w-4 h-4" /> : <Pencil className="w-4 h-4" />}
                  </button>

                  {detail.blocks.length > 0 && !generating && (
                    <button
                      type="button"
                      onClick={handleClearChapterContent}
                      disabled={clearingChapter}
                      title="删除本章已生成文档（保留章节规划）"
                      className="w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer transition-all hover:border-red-400 hover:text-red-600 disabled:opacity-60"
                      style={{
                        background: "var(--org-surface)",
                        borderColor: "var(--org-border)",
                        color: "var(--org-muted)",
                      }}
                    >
                      {clearingChapter ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Trash2 className="w-4 h-4" />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleGenerateChapter}
                    disabled={generating}
                    title={blocksToRender.length > 0 ? "重新生成" : "生成本章"}
                    className="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer transition-opacity disabled:opacity-60"
                    style={{
                      background: "var(--org-accent)",
                      color: "var(--org-accent-fg)",
                    }}
                  >
                    {generating ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Sparkles className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <h1 className="w-full text-2xl font-semibold tracking-tight leading-snug break-words">
                {detail.title}
              </h1>
            </div>

            {detail.summary_md && (
              <p className="text-xs leading-relaxed" style={{ color: "var(--org-muted)" }}>
                {detail.summary_md}
              </p>
            )}
            {editMode && (
              <div
                className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium"
                style={{ background: "var(--org-accent-soft)", color: "var(--org-accent)" }}
              >
                <Pencil className="w-3 h-3" />
                编辑模式
              </div>
            )}
            {statusMsg && (
              <div className="text-xs flex items-center gap-1.5" style={{ color: "var(--org-accent)" }}>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                {statusMsg}
              </div>
            )}
            {auditMsg && (
              <div
                className="text-xs px-3 py-2 rounded-xl border flex flex-wrap items-center justify-between gap-2"
                style={{
                  background: "var(--org-accent-soft)",
                  borderColor: "var(--org-accent-ring)",
                  color: "var(--org-accent)",
                }}
              >
                <span>{auditMsg}</span>
                <button
                  type="button"
                  onClick={() => {
                    loadChapter(chapterId).catch(() => {});
                    refreshCourse(courseId).catch(() => {});
                  }}
                  className="px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer shrink-0"
                  style={{ background: "var(--org-surface)" }}
                >
                  立即同步刷新
                </button>
              </div>
            )}
            {genError && (
              <div className="text-xs text-red-600 bg-red-50/70 px-3.5 py-2 rounded-xl border border-red-200">
                {genError}
              </div>
            )}
          </header>

          {/* Empty State */}
          {blocksToRender.length === 0 && !generating && (
            <div
              className="rounded-xl border border-dashed p-10 text-center space-y-3"
              style={{ background: "var(--org-surface-subtle)" }}
            >
              <div className="text-sm font-medium">本章尚未生成内容</div>
              <p className="text-xs max-w-md mx-auto leading-relaxed" style={{ color: "var(--org-muted)" }}>
                点击右上角生成图标，Organon 将先规划出本章全部块级目录，再严格串行逐块生成、净化格式并逐块落盘。
              </p>
              <button
                type="button"
                onClick={handleGenerateChapter}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium cursor-pointer"
                style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
              >
                <Sparkles className="w-3.5 h-3.5" />
                开始生成本章
              </button>
            </div>
          )}

          {/* Top Insert Strip (before first block) */}
          {blocksToRender.length > 0 && renderInsertStrip(-1)}

          {/* Homogeneous Blocks */}
          <div className="space-y-4">
            {blocksToRender.map((block, index) => {
              const blockIdeas = ideasByBlockId[block.id] ?? EMPTY_IDEAS_LIST;
              const shortTitle =
                block.short_title || String(block.meta?.short_title ?? block.meta?.title ?? `内容块 ${index + 1}`);
              const blockSummary = block.summary || String(block.meta?.summary ?? "");
              const isRegening = regenBlockId === block.id;
              const isStreamingThis = streamingBlockId === block.id;
              const isEditingThis = editingBlockId === block.id && editBlockDraft !== null;

              return (
                <div key={block.id} className="space-y-3">
                  <div
                    data-block-id={block.id}
                    ref={(el) => {
                      blockRefs.current[block.id] = el;
                    }}
                    onMouseUp={() => handleBlockMouseUp(block)}
                    className="group relative rounded-xl border transition-colors"
                    style={{
                      background: "var(--org-surface)",
                      borderColor: isStreamingThis ? "var(--org-accent)" : "var(--org-border)",
                    }}
                  >
                    {/* Exact Quoted Passage Highlight Flash Overlay */}
                    {quoteFlashOverlay && quoteFlashOverlay.blockId === block.id && (
                      <div
                        key={`qflash-${quoteFlashOverlay.nonce}`}
                        aria-hidden="true"
                        className="org-quote-flash-layer pointer-events-none absolute inset-0 z-10 overflow-hidden rounded-xl"
                      >
                        {quoteFlashOverlay.rects.map((r, rIdx) => (
                          <span
                            key={rIdx}
                            className="org-quote-flash absolute"
                            style={{
                              left: r.left,
                              top: r.top,
                              width: r.width,
                              height: r.height,
                            }}
                          />
                        ))}
                      </div>
                    )}

                    {/* Block Top Bar */}
                    <div
                      data-block-header="true"
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b text-xs"
                      style={{ background: "var(--org-surface-subtle)" }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="font-mono text-[11px] px-2 py-0.5 rounded-md font-medium shrink-0"
                          style={{
                            background: "var(--org-accent-soft)",
                            color: "var(--org-accent)",
                          }}
                        >
                          {BLOCK_TYPE_META[block.block_type]?.label ?? block.block_type}
                        </span>
                        <span className="font-semibold text-sm truncate" title={blockSummary}>
                          {shortTitle}
                        </span>
                        {isStreamingThis && (
                          <Loader2
                            className="w-3.5 h-3.5 animate-spin shrink-0"
                            style={{ color: "var(--org-accent)" }}
                          />
                        )}
                        {blockIdeas.length > 0 && (
                          <span
                            className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded-full shrink-0"
                            style={{ background: "var(--org-idea-bg)", color: "var(--org-muted)" }}
                          >
                            <Lightbulb className="w-3 h-3" />
                            {blockIdeas.length}
                          </span>
                        )}
                      </div>

                      {/* Right Controls: Reading controls always minimal; Edit controls ONLY in editMode */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        {block.block_type === "interactive" && Boolean(block.meta?.html_filename) && (
                          <button
                            type="button"
                            onClick={() =>
                              openTab({
                                id: `html:${courseId}:${String(block.meta.html_filename)}`,
                                kind: "html-viewer",
                                title: shortTitle,
                                courseId,
                                chapterId,
                                htmlFilename: String(block.meta.html_filename),
                              })
                            }
                            title="在独立标签页中打开交互视图"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs cursor-pointer hover:border-[var(--org-accent)]"
                            style={{ background: "var(--org-surface)" }}
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            独立打开
                          </button>
                        )}

                        {editMode && (
                          <>
                            {/* 1. Change block type */}
                            <select
                              value={block.block_type}
                              onChange={(e) =>
                                handleChangeBlockType(block, e.target.value as BlockType)
                              }
                              title="改变块类型（文档 / 交互 / 代码）"
                              className="px-2 py-1 rounded-lg border text-xs outline-none cursor-pointer"
                              style={{ background: "var(--org-surface)" }}
                            >
                              <option value="markdown">文档</option>
                              <option value="interactive">交互</option>
                              <option value="code">代码</option>
                            </select>

                            {/* 2. Regenerate block */}
                            <button
                              type="button"
                              onClick={() =>
                                setRegenPromptFor((cur) => (cur === block.id ? null : block.id))
                              }
                              disabled={generating || isRegening}
                              title="重新生成此块"
                              className="p-1.5 rounded-lg border cursor-pointer hover:border-[var(--org-accent)]"
                              style={{ background: "var(--org-surface)" }}
                            >
                              <RefreshCw
                                className={`w-3.5 h-3.5 ${isRegening ? "animate-spin" : ""}`}
                              />
                            </button>

                            {/* 3. Edit block content & metadata */}
                            <button
                              type="button"
                              onClick={() =>
                                isEditingThis
                                  ? (setEditingBlockId(null), setEditBlockDraft(null))
                                  : handleStartEditBlock(block)
                              }
                              title="编辑块内容与元信息"
                              className="p-1.5 rounded-lg border cursor-pointer hover:border-[var(--org-accent)]"
                              style={{
                                background: isEditingThis
                                  ? "var(--org-accent-soft)"
                                  : "var(--org-surface)",
                                color: isEditingThis ? "var(--org-accent)" : "var(--org-fg)",
                              }}
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>

                            {/* 4. Delete block */}
                            <button
                              type="button"
                              onClick={() => handleDeleteBlock(block.id)}
                              title="删除此块"
                              className="p-1.5 rounded-lg border cursor-pointer opacity-75 hover:opacity-100 hover:border-red-300 hover:text-red-600"
                              style={{ background: "var(--org-surface)" }}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Optional inline instruction bar for block regeneration (Edit Mode) */}
                    {editMode && regenPromptFor === block.id && (
                      <div
                        className="flex items-center gap-2 px-4 py-2.5 border-b text-xs"
                        style={{ background: "var(--org-bg)" }}
                      >
                        <input
                          autoFocus
                          value={regenInstruction}
                          onChange={(e) => setRegenInstruction(e.target.value)}
                          placeholder="输入重写方向..."
                          className="flex-1 px-3 py-1.5 rounded-lg border text-sm outline-none focus:border-[var(--org-accent)]"
                          style={{ background: "var(--org-surface)" }}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            handleRegenerateBlock(block.id, regenInstruction, block.block_type)
                          }
                          className="px-3.5 py-1.5 rounded-lg font-medium cursor-pointer"
                          style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                        >
                          执行重生成
                        </button>
                        <button
                          type="button"
                          onClick={() => setRegenPromptFor(null)}
                          className="p-1 cursor-pointer"
                          style={{ color: "var(--org-muted)" }}
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    )}

                    {/* Inline Block Editor (Edit Mode) */}
                    {editMode && isEditingThis && editBlockDraft ? (
                      <div className="p-5 space-y-3">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <label className="space-y-1">
                            <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
                              精简标题
                            </span>
                            <input
                              value={editBlockDraft.short_title}
                              onChange={(e) =>
                                setEditBlockDraft({
                                  ...editBlockDraft,
                                  short_title: e.target.value,
                                })
                              }
                              className="w-full px-3 py-1.5 rounded-lg border text-sm outline-none focus:border-[var(--org-accent)]"
                              style={{ background: "var(--org-surface-subtle)" }}
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
                              块简介
                            </span>
                            <input
                              value={editBlockDraft.summary}
                              onChange={(e) =>
                                setEditBlockDraft({ ...editBlockDraft, summary: e.target.value })
                              }
                              className="w-full px-3 py-1.5 rounded-lg border text-sm outline-none focus:border-[var(--org-accent)]"
                              style={{ background: "var(--org-surface-subtle)" }}
                            />
                          </label>
                        </div>

                        <label className="block space-y-1">
                          <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
                            块内容源码（{BLOCK_TYPE_META[editBlockDraft.block_type].label}）
                          </span>
                          <textarea
                            rows={10}
                            value={editBlockDraft.content}
                            onChange={(e) =>
                              setEditBlockDraft({ ...editBlockDraft, content: e.target.value })
                            }
                            className="w-full px-3.5 py-2.5 rounded-xl border font-mono text-xs leading-relaxed outline-none focus:border-[var(--org-accent)] resize-y"
                            style={{ background: "var(--org-surface-subtle)" }}
                          />
                        </label>

                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingBlockId(null);
                              setEditBlockDraft(null);
                            }}
                            className="px-3.5 py-1.5 rounded-lg border text-xs cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={savingBlock}
                            onClick={handleSaveEditBlock}
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                            style={{
                              background: "var(--org-accent)",
                              color: "var(--org-accent-fg)",
                            }}
                          >
                            <Save className="w-3.5 h-3.5" />
                            {savingBlock ? "保存中..." : "保存修改"}
                          </button>
                        </div>
                      </div>
                    ) : (
                      /* Normal Rendered Block Body */
                      <>
                        {block.block_type === "markdown" && (
                          <div className="px-6 py-5">
                            <MarkdownRenderer
                              content={
                                block.content ||
                                (generating ? "_等待前序块完成，即将串行生成..._" : "_空内容块_")
                              }
                              ideas={blockIdeas}
                              onHoverIdea={(idea, rect) => {
                                cancelClosePopover();
                                setHoverPopover({
                                  idea,
                                  x: Math.min(rect.left, window.innerWidth - 340),
                                  y: rect.bottom + 8,
                                });
                              }}
                              onLeaveIdea={scheduleClosePopover}
                            />
                          </div>
                        )}

                        {block.block_type === "code" && (
                          <ShikiCodeBlock
                            code={block.content || (generating ? "# 等待生成中..." : "")}
                            language={String(block.meta?.language ?? "python")}
                            theme={activeCodeTheme}
                            onSendToTerminal={(code) => sendToTerminal(`${code}\n`)}
                          />
                        )}

                        {block.block_type === "interactive" && (
                          <div className="bg-white overflow-hidden rounded-b-xl">
                            {block.content ? (
                              <AutoHeightIframe
                                title={shortTitle}
                                html={block.content}
                                minHeight={260}
                                maxHeight={3400}
                                className="rounded-b-xl"
                              />
                            ) : (
                              <div
                                className="h-[320px] flex items-center justify-center text-xs"
                                style={{ color: "var(--org-muted)" }}
                              >
                                {generating ? "正在生成纯 HTML5 交互块..." : "空白交互块"}
                              </div>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {/* Narrow Jupyter-style insert bar after every block (Edit Mode only) */}
                  {renderInsertStrip(block.ord)}
                </div>
              );
            })}
          </div>

          {/* Course Ideas summary strip */}
          {courseIdeas.length > 0 && (
            <section
              className="rounded-xl border p-4 space-y-2.5"
              style={{ background: "var(--org-surface-subtle)" }}
            >
              <div className="text-xs font-semibold flex items-center gap-1.5">
                <Lightbulb className="w-3.5 h-3.5" style={{ color: "var(--org-accent)" }} />
                本课程想法与摘录 ({courseIdeas.length})
              </div>
              <div className="space-y-2">
                {courseIdeas.slice(0, 8).map((idea) => (
                  <div
                    key={idea.id}
                    className="p-3 rounded-lg border text-xs space-y-1"
                    style={{ background: "var(--org-surface)" }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px]" style={{ color: "var(--org-muted)" }}>
                        {idea.source_type === "document"
                          ? "正文定位批注"
                          : "AI 回复摘录（无对话定位）"}
                      </span>
                      <button
                        type="button"
                        onClick={() => deleteIdea(courseId, idea.id)}
                        className="opacity-50 hover:opacity-100 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                    {idea.quote_text && (
                      <div
                        className="pl-2 border-l-2 italic line-clamp-2"
                        style={{ color: "var(--org-muted)" }}
                      >
                        {idea.quote_text}
                      </div>
                    )}
                    <MarkdownRenderer content={idea.content_md} className="text-xs" />
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Right-Side AGY-Style Minimal Block Directory Rail (isolated state prevents block re-renders on hover) */}
      {blocksToRender.length > 0 && (
        <ChapterTocRail
          blocks={blocksToRender}
          activeBlockId={activeBlockId}
          streamingBlockId={streamingBlockId}
          onSelectBlock={scrollToBlock}
        />
      )}

      {/* Floating 3-Item Selection Toolbar Directly Above Selection: Copy · Quote · Idea */}
      {selectionBar && (
        <div
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          style={{
            position: "fixed",
            left: selectionBar.x,
            top: selectionBar.y,
            background: "var(--org-surface)",
          }}
          className="z-50 inline-flex items-center gap-0.5 rounded-xl border shadow-lg px-1.5 py-1 text-xs"
        >
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(selectionBar.selectedText);
              setSelectionBar(null);
            }}
            className="px-2.5 py-1.5 rounded-lg hover:bg-[var(--org-hover)] cursor-pointer inline-flex items-center gap-1.5 font-medium"
          >
            <Copy className="w-3.5 h-3.5 opacity-75" />
            复制
          </button>
          <span className="w-px h-4" style={{ background: "var(--org-border)" }} />
          <button
            type="button"
            onClick={() => {
              addChatReference({
                id: `${selectionBar.blockId}-${Date.now()}`,
                course_id: courseId,
                chapter_id: chapterId,
                chapter_title: `${detail.chapter_number}. ${detail.title}`,
                block_id: selectionBar.blockId,
                quote_text: selectionBar.selectedText,
              });
              setSelectionBar(null);
            }}
            className="px-2.5 py-1.5 rounded-lg hover:bg-[var(--org-hover)] cursor-pointer inline-flex items-center gap-1.5 font-medium"
          >
            <Sparkles className="w-3.5 h-3.5 opacity-75" />
            引用
          </button>
          <span className="w-px h-4" style={{ background: "var(--org-border)" }} />
          <button
            type="button"
            onClick={() => {
              setIdeaDraft({ anchor: selectionBar, markdown: "" });
              setSelectionBar(null);
            }}
            className="px-2.5 py-1.5 rounded-lg hover:bg-[var(--org-hover)] cursor-pointer inline-flex items-center gap-1.5 font-medium"
          >
            <Lightbulb className="w-3.5 h-3.5 opacity-75" />
            想法
          </button>
        </div>
      )}

      {/* New Idea Markdown Input Popover */}
      {ideaDraft && (
        <div
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: "fixed",
            left: Math.min(ideaDraft.anchor.x, window.innerWidth - 360),
            top: Math.min(ideaDraft.anchor.y + 44, window.innerHeight - 260),
            background: "var(--org-surface)",
          }}
          className="z-50 w-80 rounded-xl border shadow-xl p-3 space-y-2.5"
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold flex items-center gap-1">
              <Lightbulb className="w-3.5 h-3.5" style={{ color: "var(--org-accent)" }} />
              添加想法批注
            </span>
            <button type="button" onClick={() => setIdeaDraft(null)} className="cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div
            className="text-[11px] px-2 py-1 rounded border-l-2 line-clamp-2"
            style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
          >
            {ideaDraft.anchor.selectedText}
          </div>
          <textarea
            autoFocus
            rows={3}
            value={ideaDraft.markdown}
            onChange={(e) => setIdeaDraft({ ...ideaDraft, markdown: e.target.value })}
            placeholder="支持 Markdown 与 $LaTeX$ 公式..."
            className="w-full px-2.5 py-1.5 rounded-lg border text-xs outline-none focus:border-[var(--org-accent)] resize-none"
            style={{ background: "var(--org-surface-subtle)" }}
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setIdeaDraft(null)}
              className="text-xs px-2.5 py-1 rounded-md border cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleSaveNewIdea}
              className="text-xs px-3 py-1 rounded-md font-medium cursor-pointer"
              style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
            >
              保存
            </button>
          </div>
        </div>
      )}

      {/* Hover Markdown Popover for Existing Highlighted Annotation */}
      {hoverPopover && (
        <div
          onMouseEnter={cancelClosePopover}
          onMouseLeave={scheduleClosePopover}
          style={{
            position: "fixed",
            left: hoverPopover.x,
            top: Math.min(hoverPopover.y, window.innerHeight - 240),
            background: "var(--org-surface)",
          }}
          className="z-50 w-80 rounded-xl border shadow-xl p-3 space-y-2"
        >
          <div
            className="flex items-center justify-between text-[11px]"
            style={{ color: "var(--org-muted)" }}
          >
            <span className="font-medium flex items-center gap-1">
              <Lightbulb className="w-3 h-3" style={{ color: "var(--org-accent)" }} />
              想法批注
            </span>
            <div className="flex items-center gap-1">
              {editingIdeaId !== hoverPopover.idea.id && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingIdeaId(hoverPopover.idea.id);
                    setEditingIdeaMd(hoverPopover.idea.content_md);
                  }}
                  className="p-1 rounded hover:bg-[var(--org-hover)] cursor-pointer"
                  title="编辑"
                >
                  <Pencil className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  await deleteIdea(courseId, hoverPopover.idea.id);
                  setHoverPopover(null);
                  setEditingIdeaId(null);
                }}
                className="p-1 rounded hover:bg-[var(--org-hover)] cursor-pointer"
                title="删除"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          </div>

          {editingIdeaId === hoverPopover.idea.id ? (
            <div className="space-y-2">
              <textarea
                rows={3}
                value={editingIdeaMd}
                onChange={(e) => setEditingIdeaMd(e.target.value)}
                className="w-full px-2 py-1.5 rounded-md border text-xs outline-none"
                style={{ background: "var(--org-surface-subtle)" }}
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditingIdeaId(null)}
                  className="text-xs px-2 py-0.5 rounded border cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await updateIdea(courseId, hoverPopover.idea.id, editingIdeaMd);
                    setHoverPopover((prev) =>
                      prev ? { ...prev, idea: { ...prev.idea, content_md: editingIdeaMd } } : null
                    );
                    setEditingIdeaId(null);
                  }}
                  className="text-xs px-2.5 py-0.5 rounded font-medium cursor-pointer"
                  style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                >
                  保存
                </button>
              </div>
            </div>
          ) : (
            <MarkdownRenderer content={hoverPopover.idea.content_md} className="text-xs" />
          )}
        </div>
      )}

      {/* Chapter Practice Questions Generator Modal */}
      <GenerateQuestionsModal
        open={quizModalOpen}
        chapter={detail}
        onClose={() => setQuizModalOpen(false)}
      />

      {/* Chapter Block-Type Selection Modal */}
      <ChapterGenerateModal
        open={generateModalOpen}
        chapterNumber={detail.chapter_number}
        chapterTitle={detail.title}
        isRegenerate={blocksToRender.length > 0}
        recommendedBlockTypes={detail.recommended_block_types}
        onClose={() => setGenerateModalOpen(false)}
        onConfirm={handleConfirmGenerateChapter}
      />
    </div>
  );
}

const ChapterTocRail = React.memo(function ChapterTocRail({
  blocks,
  activeBlockId,
  streamingBlockId,
  onSelectBlock,
}: {
  blocks: ChapterBlock[];
  activeBlockId: string | null;
  streamingBlockId: string | null;
  onSelectBlock: (blockId: string) => void;
}) {
  const [tocExpanded, setTocExpanded] = useState(false);
  const [hoveredTocId, setHoveredTocId] = useState<string | null>(null);

  return (
    <div
      onMouseEnter={() => setTocExpanded(true)}
      onMouseLeave={() => {
        setTocExpanded(false);
        setHoveredTocId(null);
      }}
      className="absolute left-2.5 top-1/2 -translate-y-1/2 z-30 flex items-center"
    >
      <div className="flex flex-col items-center gap-2 py-2.5 px-1.5 rounded-full">
        {blocks.map((b, idx) => {
          const isActive = activeBlockId === b.id;
          const isStreaming = streamingBlockId === b.id;
          const title =
            b.short_title || String(b.meta?.short_title ?? b.meta?.title ?? `块 ${idx + 1}`);
          return (
            <button
              key={b.id}
              type="button"
              onClick={() => onSelectBlock(b.id)}
              title={`${idx + 1}. [${BLOCK_TYPE_META[b.block_type]?.short}] ${title}`}
              className={`cursor-pointer transition-all ${isStreaming ? "animate-pulse" : ""}`}
              style={{
                width: isActive ? 9 : 6,
                height: isActive ? 9 : 6,
                borderRadius:
                  b.block_type === "code" ? 2 : b.block_type === "interactive" ? 2 : 9999,
                transform: b.block_type === "interactive" ? "rotate(45deg)" : undefined,
                backgroundColor: isActive ? "var(--org-accent)" : "var(--org-border-strong)",
              }}
            />
          );
        })}
      </div>

      {tocExpanded && (
        <div
          className="ml-2 w-72 max-h-[68vh] overflow-y-auto rounded-2xl border shadow-xl p-2.5 space-y-1"
          style={{ background: "var(--org-surface)" }}
        >
          <div
            className="px-2.5 py-1.5 text-[11px] font-semibold flex items-center justify-between border-b mb-1"
            style={{ color: "var(--org-muted)" }}
          >
            <span>本章块级目录</span>
            <span className="font-mono">{blocks.length} 块</span>
          </div>

          {blocks.map((b, i) => {
            const isActive = activeBlockId === b.id;
            const isHovered = hoveredTocId === b.id;
            const title =
              b.short_title || String(b.meta?.short_title ?? b.meta?.title ?? `块 ${i + 1}`);
            const summary = b.summary || String(b.meta?.summary ?? "");
            return (
              <button
                key={b.id}
                type="button"
                onMouseEnter={() => setHoveredTocId(b.id)}
                onClick={() => onSelectBlock(b.id)}
                className="w-full text-left px-2.5 py-2 rounded-xl cursor-pointer transition-colors space-y-1"
                style={{
                  background: isActive
                    ? "var(--org-accent-soft)"
                    : isHovered
                    ? "var(--org-hover)"
                    : "transparent",
                }}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className="text-[10px] font-mono w-4 shrink-0"
                    style={{ color: "var(--org-muted)" }}
                  >
                    {i + 1}.
                  </span>
                  <span
                    className="text-[10px] px-1.5 py-0.5 rounded font-medium shrink-0"
                    style={{
                      background: "var(--org-surface-subtle)",
                      color: isActive ? "var(--org-accent)" : "var(--org-muted)",
                    }}
                  >
                    {BLOCK_TYPE_META[b.block_type]?.short ?? b.block_type}
                  </span>
                  <span
                    className="text-xs font-medium truncate"
                    style={{ color: isActive ? "var(--org-accent)" : "var(--org-fg)" }}
                  >
                    {title}
                  </span>
                </div>
                {summary && (
                  <p
                    className="text-[11px] leading-snug pl-5 line-clamp-2"
                    style={{ color: "var(--org-muted)" }}
                  >
                    {summary}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});

const ShikiCodeBlock = React.memo(function ShikiCodeBlock({
  code,
  language,
  theme,
  onSendToTerminal,
}: {
  code: string;
  language: string;
  theme: string;
  onSendToTerminal: (code: string) => void;
}) {
  const [html, setHtml] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setHtml("");
    highlightCodeToHtml(code || "", language, theme)
      .then((res) => {
        if (!cancelled) setHtml(res);
      })
      .catch(() => {
        // The plain React text fallback remains visible if a language fails to load.
      });
    return () => {
      cancelled = true;
    };
  }, [code, language, theme]);

  return (
    <div>
      <div
        className="flex items-center justify-between px-4 py-1.5 border-b text-[11px]"
        style={{ background: "var(--org-bg)", color: "var(--org-muted)" }}
      >
        <span className="font-mono flex items-center gap-1.5">
          <Code2 className="w-3.5 h-3.5" />
          {language}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(code);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border cursor-pointer"
            style={{ background: "var(--org-surface)" }}
          >
            {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            {copied ? "已复制" : "复制"}
          </button>
          <button
            type="button"
            onClick={() => onSendToTerminal(code)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border cursor-pointer"
            style={{ background: "var(--org-surface)", color: "var(--org-accent)" }}
          >
            <TerminalIcon className="w-3 h-3" />
            发送到终端
          </button>
        </div>
      </div>
      {html ? (
        <div className="org-shiki" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre className="p-4 text-xs font-mono overflow-x-auto m-0">{code}</pre>
      )}
    </div>
  );
});

// Keep FileText imported cleanly if needed by future block headers
void FileText;
