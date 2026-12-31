import { create } from "zustand";
import { apiFetch, streamSSE } from "@/api/client";
import type {
  BlockType,
  ChapterBlock,
  ChapterDetail,
  Course,
  CourseDifficulty,
  IdeaAnnotation,
  KBCategory,
  QuestionDifficulty,
  QuestionType,
  QuestionUnitItem,
  SourceDocument,
} from "@/types/api";

export interface OutlineJobState {
  courseId: string;
  courseTitle: string;
  status: "running" | "done" | "error";
  statusMsg: string;
  error: string | null;
}

export interface ChapterJobState {
  chapterId: string;
  courseId: string;
  chapterNumber: number;
  chapterTitle: string;
  status: "running" | "done" | "error";
  statusMsg: string;
  auditMsg: string | null;
  error: string | null;
  streamingBlocks: ChapterBlock[];
  streamingBlockId: string | null;
  doneBlocks: number;
  totalBlocks: number;
}

export interface QuizJobState {
  chapterId: string;
  courseId: string;
  chapterNumber: number;
  chapterTitle: string;
  status: "running" | "done" | "error";
  minimized: boolean;
  statusMsg: string;
  doneCount: number;
  totalCount: number;
  savedQuestions: QuestionUnitItem[];
  roundNumber: number | null;
  fixedCount: number;
  error: string | null;
}

export type OpenResourceType =
  | "course"
  | "chapter"
  | "kb"
  | "question"
  | "data_root"
  | "courses_root"
  | "kb_root"
  | "library_root"
  | "questions_root"
  | "notes_root"
  | "private_root"
  | "archives_root";

interface CourseState {
  courses: Course[];
  activeCourseId: string | null;
  kbDocs: SourceDocument[];
  kbCategories: KBCategory[];
  questions: QuestionUnitItem[];
  selectedQuestionId: string | null;
  questionJump: string | null;
  outlineJobsByCourse: Record<string, OutlineJobState>;
  chapterJobsById: Record<string, ChapterJobState>;
  blockRegenChapters: Record<string, boolean>;
  quizJobsByChapter: Record<string, QuizJobState>;
  chaptersById: Record<string, ChapterDetail>;
  ideasByCourse: Record<string, IdeaAnnotation[]>;
  loadingCourses: boolean;

  setSelectedQuestionId: (questionId: string | null) => void;
  setChapterBlockRegening: (chapterId: string, active: boolean) => void;
  upsertQuestionLocal: (question: QuestionUnitItem) => void;
  startOutlineJob: (
    courseId: string,
    courseTitle: string,
    params: { instruction: string; enable_web_search: boolean; existing_content?: "preserve" | "reset" }
  ) => void;
  cancelOutlineJob: (courseId: string) => void;
  dismissOutlineJob: (courseId: string) => void;
  startChapterJob: (
    chapter: ChapterDetail,
    instruction?: string,
    allowedBlockTypes?: BlockType[],
    resume?: boolean
  ) => void;
  cancelChapterJob: (chapterId: string) => void;
  dismissChapterJob: (chapterId: string) => void;
  startChapterQuizJob: (
    chapter: ChapterDetail,
    params: {
      direction: string;
      difficulty: QuestionDifficulty;
      count: number;
      question_types: QuestionType[];
      replace_round_number?: number;
    }
  ) => void;
  cancelQuizJob: (chapterId: string) => void;
  setQuizJobMinimized: (chapterId: string, minimized: boolean) => void;
  dismissQuizJob: (chapterId: string) => void;
  refreshChapterFromDisk: (chapterId: string) => Promise<{
    chapter: ChapterDetail;
    synced_from_disk: boolean;
    writing_in_progress: boolean;
    block_count: number;
    message: string;
  }>;

  loadCourses: () => Promise<void>;
  loadKBDocs: () => Promise<void>;
  loadKBCategories: () => Promise<void>;
  loadQuestions: () => Promise<void>;
  updateQuestion: (
    questionId: string,
    patch: {
      status?: "todo" | "mastered" | "wrong";
      flagged?: boolean;
      answer_revealed?: boolean;
      idea_md?: string;
      title?: string;
      difficulty?: QuestionDifficulty;
      question_type?: QuestionType;
      knowledge_points?: string[];
      stem_md?: string;
      answer_md?: string;
      interactive_html?: string;
    }
  ) => Promise<QuestionUnitItem>;
  regenerateQuestion: (
    questionId: string,
    params?: {
      instruction?: string;
      difficulty?: QuestionDifficulty;
      question_type?: QuestionType;
    },
    signal?: AbortSignal
  ) => Promise<QuestionUnitItem>;
  exportQuestionsMarkdown: (params: {
    scope: "single" | "selected" | "round" | "chapter" | "all";
    question_id?: string;
    question_ids?: string[];
    course_id?: string;
    chapter_id?: string;
    round_number?: number;
    include_answers?: boolean;
    include_ideas?: boolean;
  }) => Promise<{ filename: string; count: number; markdown: string }>;
  deleteQuestion: (questionId: string) => Promise<void>;
  deleteQuestionsBatch: (questionIds: string[]) => Promise<number>;
  deleteChapterRound: (chapterId: string, roundNumber: number) => Promise<void>;
  refreshCoursesFromDisk: () => Promise<{
    removed_count: number;
    imported_count: number;
    updated_count: number;
  }>;
  refreshKBFromDisk: () => Promise<{
    removed_count: number;
    updated_count: number;
    imported_count: number;
  }>;
  refreshQuestionsFromDisk: () => Promise<{ removed_count: number; imported_count: number }>;
  openLocalFolder: (resourceType: OpenResourceType, resourceId?: string) => Promise<string>;
  createKBCategory: (name: string, description?: string) => Promise<KBCategory>;
  updateKBCategory: (id: string, name: string, description?: string) => Promise<KBCategory>;
  deleteKBCategory: (id: string) => Promise<void>;
  assignDocCategory: (docId: string, categoryId: string | null) => Promise<void>;
  selectCourse: (courseId: string) => void;
  refreshCourse: (courseId: string) => Promise<Course | null>;
  createCourse: (payload: {
    title: string;
    brief: string;
    mounted_category_ids: string[];
    tags?: string[];
    difficulty?: CourseDifficulty;
  }) => Promise<Course>;
  updateCourse: (courseId: string, patch: Partial<Course>) => Promise<Course>;
  deleteCourse: (courseId: string) => Promise<void>;

  loadChapter: (chapterId: string) => Promise<ChapterDetail | null>;
  setChapterDetail: (detail: ChapterDetail) => void;

  loadIdeas: (courseId: string) => Promise<void>;
  createIdea: (
    courseId: string,
    payload: {
      source_type: "document" | "chat";
      chapter_id?: string | null;
      block_id?: string | null;
      anchor?: Record<string, unknown> | null;
      quote_text: string;
      content_md: string;
    }
  ) => Promise<IdeaAnnotation>;
  updateIdea: (courseId: string, ideaId: string, content_md: string) => Promise<void>;
  deleteIdea: (courseId: string, ideaId: string) => Promise<void>;
}

const outlineControllers = new Map<string, AbortController>();
const chapterControllers = new Map<string, AbortController>();
const quizControllers = new Map<string, AbortController>();

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return err instanceof Error && err.name === "AbortError";
}

export const useCourseStore = create<CourseState>((set, get) => ({
  courses: [],
  activeCourseId: null,
  kbDocs: [],
  kbCategories: [],
  questions: [],
  selectedQuestionId: null,
  questionJump: null,
  outlineJobsByCourse: {},
  chapterJobsById: {},
  blockRegenChapters: {},
  quizJobsByChapter: {},
  chaptersById: {},
  ideasByCourse: {},
  loadingCourses: false,

  setSelectedQuestionId: (questionId) => set({ selectedQuestionId: questionId }),
  setChapterBlockRegening: (chapterId, active) =>
    set((s) => {
      const next = { ...s.blockRegenChapters };
      if (active) next[chapterId] = true;
      else delete next[chapterId];
      return { blockRegenChapters: next };
    }),
  upsertQuestionLocal: (question) =>
    set((s) => {
      const current = s.questions.find((q) => q.id === question.id);
      if (current && current.updated_at > question.updated_at) return s;
      return {
        questions: current
          ? s.questions.map((q) => (q.id === question.id ? question : q))
          : [question, ...s.questions],
      };
    }),

  startOutlineJob: (courseId, courseTitle, params) => {
    outlineControllers.get(courseId)?.abort();
    const controller = new AbortController();
    outlineControllers.set(courseId, controller);

    const initial: OutlineJobState = {
      courseId,
      courseTitle,
      status: "running",
      statusMsg: "正在规划课程大纲与章节结构...",
      error: null,
    };
    set((s) => ({
      outlineJobsByCourse: { ...s.outlineJobsByCourse, [courseId]: initial },
    }));

    const patchJob = (patch: Partial<OutlineJobState>) => {
      if (controller.signal.aborted) return;
      set((s) => {
        const cur = s.outlineJobsByCourse[courseId];
        if (!cur) return s;
        return {
          outlineJobsByCourse: { ...s.outlineJobsByCourse, [courseId]: { ...cur, ...patch } },
        };
      });
    };

    streamSSE(
      `/api/courses/${encodeURIComponent(courseId)}/outline/generate`,
      params,
      (evt) => {
        const data = evt.data as Record<string, unknown>;
        if (evt.event === "status") {
          patchJob({ statusMsg: String(data.message ?? "") });
        } else if (evt.event === "error") {
          outlineControllers.delete(courseId);
          patchJob({
            status: "error",
            error: String(data.message ?? "生成大纲失败"),
            statusMsg: "",
          });
        } else if (evt.event === "done") {
          outlineControllers.delete(courseId);
          patchJob({
            status: "done",
            statusMsg: "大纲规划已完成并保存",
          });
          if (params.existing_content === "reset") {
            set((s) => ({
              chaptersById: Object.fromEntries(
                Object.entries(s.chaptersById).filter(([, ch]) => ch.course_id !== courseId)
              ),
            }));
            get().loadQuestions().catch(() => {});
            get().loadIdeas(courseId).catch(() => {});
          }
          get().refreshCourse(courseId).catch(() => {});
        }
      },
      controller.signal
    ).catch((err) => {
      outlineControllers.delete(courseId);
      if (isAbortError(err, controller.signal)) return;
      patchJob({
        status: "error",
        error: String(err),
        statusMsg: "",
      });
    });
  },

  cancelOutlineJob: (courseId) => {
    const ctrl = outlineControllers.get(courseId);
    outlineControllers.delete(courseId);
    ctrl?.abort();
    set((s) => {
      const next = { ...s.outlineJobsByCourse };
      delete next[courseId];
      return { outlineJobsByCourse: next };
    });
    get().refreshCourse(courseId).catch(() => {});
  },

  dismissOutlineJob: (courseId) =>
    set((s) => {
      const next = { ...s.outlineJobsByCourse };
      delete next[courseId];
      return { outlineJobsByCourse: next };
    }),

  startChapterJob: (chapter, instruction = "", allowedBlockTypes, resume = false) => {
    const chId = chapter.id;
    const courseId = chapter.course_id;
    if (get().chapterJobsById[chId]?.status === "running") return;
    chapterControllers.get(chId)?.abort();
    const controller = new AbortController();
    chapterControllers.set(chId, controller);

    const existingBlocks = resume ? [...(chapter.blocks ?? [])] : [];
    const existingDone = existingBlocks.filter((b) => Boolean(b.content?.trim())).length;

    const initial: ChapterJobState = {
      chapterId: chId,
      courseId,
      chapterNumber: chapter.chapter_number,
      chapterTitle: chapter.title,
      status: "running",
      statusMsg: resume ? "正在继续生成剩余内容块..." : "正在规划本章块级目录...",
      auditMsg: null,
      error: null,
      streamingBlocks: existingBlocks,
      streamingBlockId: null,
      doneBlocks: existingDone,
      totalBlocks: existingBlocks.length,
    };
    set((s) => ({
      chapterJobsById: { ...s.chapterJobsById, [chId]: initial },
    }));
    // Refresh course workspace so the sidebar status dot immediately reflects generating state
    get().refreshCourse(courseId).catch(() => {});

    const patchJob = (patch: Partial<ChapterJobState>) => {
      if (controller.signal.aborted) return;
      set((s) => {
        const cur = s.chapterJobsById[chId];
        if (!cur) return s;
        return {
          chapterJobsById: { ...s.chapterJobsById, [chId]: { ...cur, ...patch } },
        };
      });
    };

    let working: ChapterBlock[] = [...existingBlocks];
    let deltaTimer: ReturnType<typeof setTimeout> | null = null;
    const flushWorking = () => {
      deltaTimer = null;
      patchJob({ streamingBlocks: [...working] });
    };
    const scheduleWorkingFlush = () => {
      if (!deltaTimer) {
        deltaTimer = setTimeout(flushWorking, 65);
      }
    };

    streamSSE(
      `/api/chapters/${encodeURIComponent(chId)}/generate`,
      {
        instruction,
        resume,
        ...(allowedBlockTypes && allowedBlockTypes.length > 0
          ? { allowed_block_types: allowedBlockTypes }
          : {}),
      },
      (evt) => {
        const data = evt.data as Record<string, unknown>;
        if (evt.event === "status") {
          patchJob({ statusMsg: String(data.message ?? "") });
        } else if (evt.event === "plan") {
          const planned = (data.blocks as Array<Record<string, unknown>>) ?? [];
          const isResumed = Boolean(data.resumed);
          working = planned.map((p, idx) => ({
            id: String(p.id),
            chapter_id: chId,
            ord: idx,
            block_type: (p.block_type as BlockType) ?? "markdown",
            short_title: String(p.short_title ?? `内容块 ${idx + 1}`),
            summary: String(p.summary ?? ""),
            content: typeof p.content === "string" ? p.content : "",
            meta: (p.meta as Record<string, unknown>) ?? {
              title: String(p.short_title ?? `内容块 ${idx + 1}`),
              short_title: String(p.short_title ?? `内容块 ${idx + 1}`),
              summary: String(p.summary ?? ""),
              language: p.language ? String(p.language) : undefined,
            },
            updated_at: new Date().toISOString(),
          }));
          const doneCount = working.filter((b) => Boolean(b.content?.trim())).length;
          patchJob({
            streamingBlocks: [...working],
            totalBlocks: working.length,
            doneBlocks: doneCount,
            statusMsg: isResumed
              ? `继续生成剩余 ${working.length - doneCount} 个内容块...`
              : `已规划 ${working.length} 个内容块，开始严格串行生成...`,
          });
        } else if (evt.event === "block_start") {
          const bid = String(data.id);
          const idx = Number(data.ord ?? working.length);
          const incoming: ChapterBlock = {
            id: bid,
            chapter_id: chId,
            ord: idx,
            block_type: (data.block_type as BlockType) ?? "markdown",
            short_title: String(data.short_title ?? `内容块 ${idx + 1}`),
            summary: String(data.summary ?? ""),
            content: "",
            meta: (data.meta as Record<string, unknown>) ?? {},
            updated_at: new Date().toISOString(),
          };
          const exists = working.some((b) => b.id === bid);
          working = exists
            ? working.map((b) => (b.id === bid ? { ...b, ...incoming } : b))
            : [...working, incoming];
          patchJob({
            streamingBlockId: bid,
            streamingBlocks: [...working],
            statusMsg: `正在生成第 ${idx + 1}/${Math.max(working.length, idx + 1)} 块：${incoming.short_title}`,
          });
        } else if (evt.event === "block_delta") {
          const bid = String(data.id);
          const delta = String(data.delta ?? "");
          working = working.map((b) =>
            b.id === bid ? { ...b, content: b.content + delta } : b
          );
          scheduleWorkingFlush();
        } else if (evt.event === "block_saved" || evt.event === "block_staged") {
          if (deltaTimer) {
            clearTimeout(deltaTimer);
            deltaTimer = null;
          }
          const saved = data as unknown as ChapterBlock;
          working = working.map((b) => (b.id === saved.id ? saved : b));
          const doneCount = working.filter((b) => Boolean(b.content?.trim())).length;
          patchJob({
            streamingBlocks: [...working],
            doneBlocks: doneCount,
          });
        } else if (evt.event === "audit") {
          const fixed = Number(data.fixed ?? data.fixed_count ?? 0);
          patchJob({
            auditMsg:
              fixed > 0
                ? `全文审校完成：已自动修复 ${fixed} 处格式/隔离问题`
                : "全文格式与渲染完整性检查通过",
          });
        } else if (evt.event === "error") {
          chapterControllers.delete(chId);
          if (deltaTimer) {
            clearTimeout(deltaTimer);
            deltaTimer = null;
          }
          patchJob({
            status: "error",
            error: String(data.message ?? "章节生成失败"),
            statusMsg: "",
            streamingBlockId: null,
          });
          // Reload any blocks that were already persisted to disk/SQLite before the failure
          get().loadChapter(chId).catch(() => {});
        } else if (evt.event === "done") {
          chapterControllers.delete(chId);
          if (deltaTimer) {
            clearTimeout(deltaTimer);
            deltaTimer = null;
          }
          patchJob({
            status: "done",
            statusMsg: "全章生成并落盘完成",
            streamingBlockId: null,
            doneBlocks: working.length,
            totalBlocks: working.length,
          });
          Promise.all([get().loadChapter(chId), get().refreshCourse(courseId)]).catch(() => {});
        }
      },
      controller.signal
    ).catch((err) => {
      chapterControllers.delete(chId);
      if (deltaTimer) {
        clearTimeout(deltaTimer);
        deltaTimer = null;
      }
      if (isAbortError(err, controller.signal)) return;
      patchJob({
        status: "error",
        error: String(err),
        statusMsg: "",
        streamingBlockId: null,
      });
      get().loadChapter(chId).catch(() => {});
    });
  },

  cancelChapterJob: (chapterId) => {
    const courseId = get().chapterJobsById[chapterId]?.courseId;
    const ctrl = chapterControllers.get(chapterId);
    chapterControllers.delete(chapterId);
    ctrl?.abort();
    set((s) => {
      const nextJobs = { ...s.chapterJobsById };
      delete nextJobs[chapterId];
      // Immediately clear pulsing 'generating' status in sidebar optimistically
      const nextCourses = s.courses.map((c) => {
        if (courseId && c.id !== courseId) return c;
        return {
          ...c,
          chapters: c.chapters.map((ch) =>
            ch.id === chapterId && ch.status === "generating"
              ? { ...ch, status: "planned" as const }
              : ch
          ),
        };
      });
      return { chapterJobsById: nextJobs, courses: nextCourses };
    });
    // Wait briefly for backend finally-block to restore chapter status in SQLite, then sync
    setTimeout(() => {
      get().loadChapter(chapterId).catch(() => {});
      if (courseId) get().refreshCourse(courseId).catch(() => {});
    }, 280);
  },

  dismissChapterJob: (chapterId) =>
    set((s) => {
      const next = { ...s.chapterJobsById };
      delete next[chapterId];
      return { chapterJobsById: next };
    }),

  startChapterQuizJob: (chapter, params) => {
    const chId = chapter.id;
    if (get().quizJobsByChapter[chId]?.status === "running") return;
    quizControllers.get(chId)?.abort();
    const controller = new AbortController();
    quizControllers.set(chId, controller);

    const initialJob: QuizJobState = {
      chapterId: chId,
      courseId: chapter.course_id,
      chapterNumber: chapter.chapter_number,
      chapterTitle: chapter.title,
      status: "running",
      minimized: false,
      statusMsg: "正在准备命题蓝图...",
      doneCount: 0,
      totalCount: params.count,
      savedQuestions: [],
      roundNumber: null,
      fixedCount: 0,
      error: null,
    };

    set((s) => ({
      quizJobsByChapter: { ...s.quizJobsByChapter, [chId]: initialJob },
    }));

    const patchJob = (patch: Partial<QuizJobState>) => {
      if (controller.signal.aborted) return;
      set((s) => {
        const cur = s.quizJobsByChapter[chId];
        if (!cur) return s;
        return {
          quizJobsByChapter: { ...s.quizJobsByChapter, [chId]: { ...cur, ...patch } },
        };
      });
    };

    let fixedCount = 0;
    streamSSE(
      `/api/chapters/${encodeURIComponent(chId)}/questions/generate`,
      params,
      (evt) => {
        const data = evt.data as Record<string, unknown>;
        if (evt.event === "status") {
          patchJob({ statusMsg: String(data.message ?? "") });
        } else if (evt.event === "plan") {
          patchJob({
            totalCount: Number(data.count ?? params.count),
            roundNumber: Number(data.round_number ?? 1),
          });
        } else if (evt.event === "question_saved") {
          if (controller.signal.aborted) return;
          const idx = Number(data.index ?? 0);
          const total = Number(data.total ?? params.count);
          const q = data.question as QuestionUnitItem | undefined;
          set((s) => {
            const cur = s.quizJobsByChapter[chId];
            if (!cur) return s;
            return {
              quizJobsByChapter: {
                ...s.quizJobsByChapter,
                [chId]: {
                  ...cur,
                  roundNumber: q?.round_number ?? cur.roundNumber,
                  doneCount: idx,
                  totalCount: total,
                  savedQuestions: q ? [...cur.savedQuestions, q] : cur.savedQuestions,
                },
              },
            };
          });
        } else if (evt.event === "review") {
          fixedCount = Number(data.fixed ?? 0);
          patchJob({ fixedCount });
        } else if (evt.event === "error") {
          quizControllers.delete(chId);
          patchJob({
            status: "error",
            error: String(data.message ?? "生成习题失败"),
            statusMsg: "",
          });
        } else if (evt.event === "done") {
          quizControllers.delete(chId);
          patchJob({
            status: "done",
            roundNumber: Number(data.round_number ?? 1),
            savedQuestions: (data.questions ?? []) as QuestionUnitItem[],
            doneCount: Number(data.count ?? params.count),
            totalCount: Number(data.count ?? params.count),
            fixedCount,
            statusMsg: "",
          });
          get().loadQuestions().catch(() => {});
        }
      },
      controller.signal
    ).catch((err) => {
      quizControllers.delete(chId);
      if (isAbortError(err, controller.signal)) return;
      patchJob({
        status: "error",
        error: String(err),
        statusMsg: "",
      });
    });
  },

  cancelQuizJob: (chapterId) => {
    const ctrl = quizControllers.get(chapterId);
    quizControllers.delete(chapterId);
    ctrl?.abort();
    set((s) => {
      const next = { ...s.quizJobsByChapter };
      delete next[chapterId];
      return { quizJobsByChapter: next };
    });
    get().loadQuestions().catch(() => {});
  },

  setQuizJobMinimized: (chapterId, minimized) =>
    set((s) => {
      const cur = s.quizJobsByChapter[chapterId];
      if (!cur) return s;
      return {
        quizJobsByChapter: {
          ...s.quizJobsByChapter,
          [chapterId]: { ...cur, minimized },
        },
      };
    }),

  dismissQuizJob: (chapterId) =>
    set((s) => {
      const next = { ...s.quizJobsByChapter };
      delete next[chapterId];
      return { quizJobsByChapter: next };
    }),

  refreshChapterFromDisk: async (chapterId) => {
    const res = await apiFetch<{
      chapter: ChapterDetail;
      synced_from_disk: boolean;
      writing_in_progress: boolean;
      block_count: number;
      message: string;
    }>(`/api/chapters/${encodeURIComponent(chapterId)}/refresh`, {
      method: "POST",
    });
    set((s) => ({
      chaptersById: { ...s.chaptersById, [chapterId]: res.chapter },
    }));
    get().refreshCourse(res.chapter.course_id).catch(() => {});
    return res;
  },

  loadCourses: async () => {
    set({ loadingCourses: true });
    try {
      const courses = await apiFetch<Course[]>("/api/courses");
      const current = get().activeCourseId;
      const nextActive =
        current && courses.some((c) => c.id === current) ? current : courses[0]?.id ?? null;
      set({ courses, activeCourseId: nextActive });
      if (nextActive) {
        get().loadIdeas(nextActive).catch(() => {});
      }
    } finally {
      set({ loadingCourses: false });
    }
  },

  loadKBDocs: async () => {
    const kbDocs = await apiFetch<SourceDocument[]>("/api/kb/documents");
    set({ kbDocs });
  },

  loadKBCategories: async () => {
    const kbCategories = await apiFetch<KBCategory[]>("/api/kb/categories");
    set({ kbCategories });
  },

  loadQuestions: async () => {
    const questions = await apiFetch<QuestionUnitItem[]>("/api/questions");
    set((s) => {
      const valid =
        s.selectedQuestionId && questions.some((q) => q.id === s.selectedQuestionId);
      return {
        questions,
        selectedQuestionId: valid ? s.selectedQuestionId : questions[0]?.id ?? null,
      };
    });
  },

  updateQuestion: async (questionId, patch) => {
    const updated = await apiFetch<QuestionUnitItem>(
      `/api/questions/${encodeURIComponent(questionId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      }
    );
    set((s) => ({
      questions: s.questions.map((q) => (q.id === questionId ? updated : q)),
    }));
    return updated;
  },

  regenerateQuestion: async (questionId, params = {}, signal) => {
    const updated = await apiFetch<QuestionUnitItem>(
      `/api/questions/${encodeURIComponent(questionId)}/regenerate`,
      {
        method: "POST",
        body: JSON.stringify(params),
        signal,
      }
    );
    set((s) => ({
      questions: s.questions.map((q) => (q.id === questionId ? updated : q)),
    }));
    return updated;
  },

  exportQuestionsMarkdown: async (params) => {
    return apiFetch<{ filename: string; count: number; markdown: string }>(
      "/api/questions/export",
      {
        method: "POST",
        body: JSON.stringify(params),
      }
    );
  },

  deleteQuestion: async (questionId) => {
    await apiFetch(`/api/questions/${encodeURIComponent(questionId)}`, {
      method: "DELETE",
    });
    // Reload to reflect dynamically compacted round numbers
    await get().loadQuestions();
  },

  deleteQuestionsBatch: async (questionIds) => {
    let deleted = 0;
    for (const qid of questionIds) {
      await apiFetch(`/api/questions/${encodeURIComponent(qid)}`, {
        method: "DELETE",
      });
      deleted += 1;
    }
    await get().loadQuestions();
    return deleted;
  },

  deleteChapterRound: async (chapterId, roundNumber) => {
    await apiFetch(
      `/api/chapters/${encodeURIComponent(chapterId)}/questions/rounds/${roundNumber}`,
      { method: "DELETE" }
    );
    await get().loadQuestions();
  },

  refreshCoursesFromDisk: async () => {
    const res = await apiFetch<{
      courses: Course[];
      removed_count: number;
      imported_count: number;
      updated_count: number;
    }>("/api/courses/refresh", { method: "POST" });
    const current = get().activeCourseId;
    const nextActive =
      current && res.courses.some((c) => c.id === current)
        ? current
        : res.courses[0]?.id ?? null;
    set({ courses: res.courses, activeCourseId: nextActive });
    return {
      removed_count: res.removed_count,
      imported_count: res.imported_count,
      updated_count: res.updated_count,
    };
  },

  refreshKBFromDisk: async () => {
    const res = await apiFetch<{
      documents: SourceDocument[];
      categories: KBCategory[];
      removed_count: number;
      updated_count: number;
      imported_count?: number;
    }>("/api/kb/refresh", { method: "POST" });
    set({ kbDocs: res.documents, kbCategories: res.categories });
    return {
      removed_count: res.removed_count,
      updated_count: res.updated_count,
      imported_count: res.imported_count ?? 0,
    };
  },

  refreshQuestionsFromDisk: async () => {
    const res = await apiFetch<{
      questions: QuestionUnitItem[];
      removed_count: number;
      imported_count: number;
    }>("/api/questions/refresh", { method: "POST" });
    set({ questions: res.questions });
    return { removed_count: res.removed_count, imported_count: res.imported_count };
  },

  openLocalFolder: async (resourceType, resourceId) => {
    const res = await apiFetch<{ ok: boolean; path: string }>("/api/fs/open", {
      method: "POST",
      body: JSON.stringify({
        resource_type: resourceType,
        resource_id: resourceId ?? null,
      }),
    });
    return res.path;
  },

  createKBCategory: async (name, description = "") => {
    const created = await apiFetch<KBCategory>("/api/kb/categories", {
      method: "POST",
      body: JSON.stringify({ name, description }),
    });
    await get().loadKBCategories();
    return created;
  },

  updateKBCategory: async (id, name, description = "") => {
    const updated = await apiFetch<KBCategory>(`/api/kb/categories/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ name, description }),
    });
    await Promise.all([get().loadKBCategories(), get().loadKBDocs()]);
    return updated;
  },

  deleteKBCategory: async (id) => {
    await apiFetch(`/api/kb/categories/${encodeURIComponent(id)}`, { method: "DELETE" });
    await Promise.all([get().loadKBCategories(), get().loadKBDocs(), get().loadCourses()]);
  },

  assignDocCategory: async (docId, categoryId) => {
    await apiFetch(`/api/kb/documents/${encodeURIComponent(docId)}/category`, {
      method: "PATCH",
      body: JSON.stringify({ category_id: categoryId }),
    });
    await Promise.all([get().loadKBDocs(), get().loadKBCategories()]);
  },

  selectCourse: (courseId) => {
    set({ activeCourseId: courseId });
    get().loadIdeas(courseId).catch(() => {});
  },

  refreshCourse: async (courseId) => {
    try {
      const updated = await apiFetch<Course>(`/api/courses/${encodeURIComponent(courseId)}`);
      set((s) => ({
        courses: s.courses.some((c) => c.id === courseId)
          ? s.courses.map((c) => (c.id === courseId ? updated : c))
          : [updated, ...s.courses],
      }));
      return updated;
    } catch {
      return null;
    }
  },

  createCourse: async (payload) => {
    const created = await apiFetch<Course>("/api/courses", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    set((s) => ({
      courses: [created, ...s.courses],
      activeCourseId: created.id,
    }));
    return created;
  },

  updateCourse: async (courseId, patch) => {
    const updated = await apiFetch<Course>(`/api/courses/${encodeURIComponent(courseId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    set((s) => ({
      courses: s.courses.map((c) => (c.id === courseId ? updated : c)),
    }));
    return updated;
  },

  deleteCourse: async (courseId) => {
    await apiFetch(`/api/courses/${encodeURIComponent(courseId)}`, { method: "DELETE" });
    set((s) => {
      const next = s.courses.filter((c) => c.id !== courseId);
      return {
        courses: next,
        activeCourseId:
          s.activeCourseId === courseId ? next[0]?.id ?? null : s.activeCourseId,
      };
    });
  },

  loadChapter: async (chapterId) => {
    const detail = await apiFetch<ChapterDetail>(
      `/api/chapters/${encodeURIComponent(chapterId)}`
    );
    set((s) => ({
      chaptersById: { ...s.chaptersById, [chapterId]: detail },
    }));
    return detail;
  },

  setChapterDetail: (detail) =>
    set((s) => ({
      chaptersById: { ...s.chaptersById, [detail.id]: detail },
    })),

  loadIdeas: async (courseId) => {
    const ideas = await apiFetch<IdeaAnnotation[]>(
      `/api/courses/${encodeURIComponent(courseId)}/ideas`
    );
    set((s) => ({
      ideasByCourse: { ...s.ideasByCourse, [courseId]: ideas },
    }));
  },

  createIdea: async (courseId, payload) => {
    const created = await apiFetch<IdeaAnnotation>(
      `/api/courses/${encodeURIComponent(courseId)}/ideas`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    );
    set((s) => ({
      ideasByCourse: {
        ...s.ideasByCourse,
        [courseId]: [created, ...(s.ideasByCourse[courseId] ?? [])],
      },
    }));
    return created;
  },

  updateIdea: async (courseId, ideaId, content_md) => {
    const updated = await apiFetch<IdeaAnnotation>(`/api/ideas/${encodeURIComponent(ideaId)}`, {
      method: "PATCH",
      body: JSON.stringify({ content_md }),
    });
    set((s) => ({
      ideasByCourse: {
        ...s.ideasByCourse,
        [courseId]: (s.ideasByCourse[courseId] ?? []).map((i) =>
          i.id === ideaId ? updated : i
        ),
      },
    }));
  },

  deleteIdea: async (courseId, ideaId) => {
    await apiFetch(`/api/ideas/${encodeURIComponent(ideaId)}`, { method: "DELETE" });
    set((s) => ({
      ideasByCourse: {
        ...s.ideasByCourse,
        [courseId]: (s.ideasByCourse[courseId] ?? []).filter((i) => i.id !== ideaId),
      },
    }));
  },
}));
