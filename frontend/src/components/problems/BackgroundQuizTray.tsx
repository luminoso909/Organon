import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  FileText,
  ListChecks,
  Loader2,
  Maximize2,
  X,
} from "lucide-react";
import { useCourseStore } from "@/stores/courseStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";

/** Floating bottom-right progress pills for background outline, chapter, and quiz jobs. */
export function BackgroundQuizTray() {
  const outlineJobsByCourse = useCourseStore((s) => s.outlineJobsByCourse);
  const chapterJobsById = useCourseStore((s) => s.chapterJobsById);
  const quizJobsByChapter = useCourseStore((s) => s.quizJobsByChapter);
  const dismissOutlineJob = useCourseStore((s) => s.dismissOutlineJob);
  const cancelOutlineJob = useCourseStore((s) => s.cancelOutlineJob);
  const dismissChapterJob = useCourseStore((s) => s.dismissChapterJob);
  const cancelChapterJob = useCourseStore((s) => s.cancelChapterJob);
  const setQuizJobMinimized = useCourseStore((s) => s.setQuizJobMinimized);
  const dismissQuizJob = useCourseStore((s) => s.dismissQuizJob);
  const cancelQuizJob = useCourseStore((s) => s.cancelQuizJob);
  const openTab = useWorkspaceStore((s) => s.openTab);
  const activePrimaryTabId = useWorkspaceStore((s) => s.activePrimaryTabId);

  const visibleOutlines = Object.values(outlineJobsByCourse).filter(
    (j) =>
      j.status === "done" ||
      j.status === "error" ||
      (j.status === "running" && activePrimaryTabId !== `outline:${j.courseId}`)
  );

  const visibleChapters = Object.values(chapterJobsById).filter(
    (j) =>
      j.status === "done" ||
      j.status === "error" ||
      (j.status === "running" && activePrimaryTabId !== `chapter:${j.chapterId}`)
  );

  const visibleQuizzes = Object.values(quizJobsByChapter).filter(
    (j) => j.minimized || j.status === "done" || j.status === "error"
  );

  if (
    visibleOutlines.length === 0 &&
    visibleChapters.length === 0 &&
    visibleQuizzes.length === 0
  ) {
    return null;
  }

  return (
    <div className="fixed bottom-4 right-5 z-40 flex flex-col gap-2 max-w-xs pointer-events-auto">
      {/* Background Outline Jobs */}
      {visibleOutlines.map((job) => (
        <div
          key={`outline-${job.courseId}`}
          className="rounded-2xl border shadow-xl px-3.5 py-2.5 text-xs space-y-1.5 backdrop-blur-md"
          style={{ background: "var(--org-surface)" }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0 font-medium">
              {job.status === "running" ? (
                <Loader2
                  className="w-3.5 h-3.5 animate-spin shrink-0"
                  style={{ color: "var(--org-accent)" }}
                />
              ) : job.status === "done" ? (
                <CheckCircle2
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: "var(--org-accent)" }}
                />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 shrink-0 text-red-500" />
              )}
              <BookOpen className="w-3.5 h-3.5 shrink-0 opacity-65" />
              <span className="truncate">
                大纲 · {job.courseTitle}
                {job.status === "done"
                  ? "（已完成）"
                  : job.status === "error"
                  ? "（失败）"
                  : ""}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => {
                  openTab({
                    id: `outline:${job.courseId}`,
                    kind: "course-outline",
                    title: job.courseTitle,
                    courseId: job.courseId,
                  });
                  if (job.status === "done") dismissOutlineJob(job.courseId);
                }}
                title="查看课程大纲"
                className="px-2 py-0.5 rounded-md text-[11px] font-medium cursor-pointer"
                style={{
                  background:
                    job.status === "done" ? "var(--org-accent)" : "var(--org-accent-soft)",
                  color:
                    job.status === "done" ? "var(--org-accent-fg)" : "var(--org-accent)",
                }}
              >
                查看
              </button>
              {job.status === "running" && (
                <button
                  type="button"
                  onClick={() => cancelOutlineJob(job.courseId)}
                  title="取消大纲生成"
                  className="px-2 py-0.5 rounded-md border text-[11px] font-medium cursor-pointer transition-opacity hover:opacity-85"
                  style={{
                    background: "var(--org-accent-soft)",
                    borderColor: "var(--org-accent-ring)",
                    color: "var(--org-accent)",
                  }}
                >
                  取消
                </button>
              )}
              {job.status !== "running" && (
                <button
                  type="button"
                  onClick={() => dismissOutlineJob(job.courseId)}
                  className="p-1 rounded-md cursor-pointer hover:bg-[var(--org-hover)]"
                  style={{ color: "var(--org-muted)" }}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {job.status === "running" && (
            <div className="text-[11px] truncate" style={{ color: "var(--org-muted)" }}>
              {job.statusMsg || "后台规划中..."}
            </div>
          )}
          {job.status === "error" && job.error && (
            <div className="text-[11px] text-red-600 line-clamp-2">{job.error}</div>
          )}
        </div>
      ))}

      {/* Background Chapter Jobs */}
      {visibleChapters.map((job) => {
        const pct =
          job.totalBlocks > 0 ? Math.round((job.doneBlocks / job.totalBlocks) * 100) : 12;
        return (
          <div
            key={`chapter-${job.chapterId}`}
            className="rounded-2xl border shadow-xl px-3.5 py-2.5 text-xs space-y-1.5 backdrop-blur-md"
            style={{ background: "var(--org-surface)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0 font-medium">
                {job.status === "running" ? (
                  <Loader2
                    className="w-3.5 h-3.5 animate-spin shrink-0"
                    style={{ color: "var(--org-accent)" }}
                  />
                ) : job.status === "done" ? (
                  <CheckCircle2
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: "var(--org-accent)" }}
                  />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 text-red-500" />
                )}
                <FileText className="w-3.5 h-3.5 shrink-0 opacity-65" />
                <span className="truncate">
                  Ch.{job.chapterNumber} 正文
                  {job.status === "running" && job.totalBlocks > 0
                    ? ` (${job.doneBlocks}/${job.totalBlocks})`
                    : job.status === "done"
                    ? "（已完成）"
                    : job.status === "error"
                    ? "（失败）"
                    : ""}
                </span>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    openTab({
                      id: `chapter:${job.chapterId}`,
                      kind: "chapter",
                      title: `${job.chapterNumber}. ${job.chapterTitle}`,
                      courseId: job.courseId,
                      chapterId: job.chapterId,
                    });
                    if (job.status === "done") dismissChapterJob(job.chapterId);
                  }}
                  title="跳转到该章节"
                  className="px-2 py-0.5 rounded-md text-[11px] font-medium cursor-pointer"
                  style={{
                    background:
                      job.status === "done" ? "var(--org-accent)" : "var(--org-accent-soft)",
                    color:
                      job.status === "done" ? "var(--org-accent-fg)" : "var(--org-accent)",
                  }}
                >
                  打开
                </button>
                {job.status === "running" && (
                  <button
                    type="button"
                    onClick={() => cancelChapterJob(job.chapterId)}
                    title="取消章节生成"
                    className="px-2 py-0.5 rounded-md border text-[11px] font-medium cursor-pointer transition-opacity hover:opacity-85"
                    style={{
                      background: "var(--org-accent-soft)",
                      borderColor: "var(--org-accent-ring)",
                      color: "var(--org-accent)",
                    }}
                  >
                    取消
                  </button>
                )}
                {job.status !== "running" && (
                  <button
                    type="button"
                    onClick={() => dismissChapterJob(job.chapterId)}
                    className="p-1 rounded-md cursor-pointer hover:bg-[var(--org-hover)]"
                    style={{ color: "var(--org-muted)" }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {job.status === "running" && (
              <>
                <div className="text-[11px] truncate" style={{ color: "var(--org-muted)" }}>
                  {job.statusMsg || "后台逐块生成并落盘中..."}
                </div>
                <div
                  className="h-1 rounded-full overflow-hidden"
                  style={{ background: "var(--org-surface-subtle)" }}
                >
                  <div
                    className="h-full transition-all duration-300"
                    style={{ width: `${pct}%`, background: "var(--org-accent)" }}
                  />
                </div>
              </>
            )}

            {job.status === "error" && job.error && (
              <div className="text-[11px] text-red-600 line-clamp-2">{job.error}</div>
            )}
          </div>
        );
      })}

      {/* Background Quiz Jobs */}
      {visibleQuizzes.map((job) => {
        const pct =
          job.totalCount > 0 ? Math.round((job.doneCount / job.totalCount) * 100) : 0;
        return (
          <div
            key={`quiz-${job.chapterId}`}
            className="rounded-2xl border shadow-xl px-3.5 py-2.5 text-xs space-y-1.5 backdrop-blur-md"
            style={{ background: "var(--org-surface)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0 font-medium">
                {job.status === "running" ? (
                  <Loader2
                    className="w-3.5 h-3.5 animate-spin shrink-0"
                    style={{ color: "var(--org-accent)" }}
                  />
                ) : job.status === "done" ? (
                  <CheckCircle2
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: "var(--org-accent)" }}
                  />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 text-red-500" />
                )}
                <ListChecks className="w-3.5 h-3.5 shrink-0 opacity-65" />
                <span className="truncate">
                  Ch.{job.chapterNumber} 习题
                  {job.status === "running"
                    ? ` (${job.doneCount}/${job.totalCount})`
                    : job.status === "done"
                    ? ` · 第 ${job.roundNumber ?? 1} 轮已完成`
                    : "生成失败"}
                </span>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {job.status === "running" && (
                  <>
                    <button
                      type="button"
                      onClick={() => cancelQuizJob(job.chapterId)}
                      title="取消习题生成"
                      className="px-2 py-0.5 rounded-md border text-[11px] font-medium cursor-pointer transition-opacity hover:opacity-85"
                      style={{
                        background: "var(--org-accent-soft)",
                        borderColor: "var(--org-accent-ring)",
                        color: "var(--org-accent)",
                      }}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setQuizJobMinimized(job.chapterId, false);
                        openTab({
                          id: `chapter:${job.chapterId}`,
                          kind: "chapter",
                          title: `${job.chapterNumber}. ${job.chapterTitle}`,
                          courseId: job.courseId,
                          chapterId: job.chapterId,
                        });
                      }}
                      title="展开查看进度"
                      className="p-1 rounded-md cursor-pointer hover:bg-[var(--org-hover)]"
                      style={{ color: "var(--org-muted)" }}
                    >
                      <Maximize2 className="w-3 h-3" />
                    </button>
                  </>
                )}
                {job.status === "done" && (
                  <button
                    type="button"
                    onClick={() => {
                      dismissQuizJob(job.chapterId);
                      openTab({
                        id: `problems:chapter:${job.chapterId}`,
                        kind: "problems",
                        title: `Ch.${job.chapterNumber} 题库`,
                        courseId: job.courseId,
                        chapterId: job.chapterId,
                      });
                    }}
                    className="px-2 py-0.5 rounded-md text-[11px] font-medium cursor-pointer"
                    style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                  >
                    做题
                  </button>
                )}
                {job.status !== "running" && (
                  <button
                    type="button"
                    onClick={() => dismissQuizJob(job.chapterId)}
                    className="p-1 rounded-md cursor-pointer hover:bg-[var(--org-hover)]"
                    style={{ color: "var(--org-muted)" }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {job.status === "running" && (
              <>
                <div className="text-[11px] truncate" style={{ color: "var(--org-muted)" }}>
                  {job.statusMsg || "后台命制并审校中..."}
                </div>
                <div
                  className="h-1 rounded-full overflow-hidden"
                  style={{ background: "var(--org-surface-subtle)" }}
                >
                  <div
                    className="h-full transition-all duration-300"
                    style={{ width: `${pct}%`, background: "var(--org-accent)" }}
                  />
                </div>
              </>
            )}

            {job.status === "error" && job.error && (
              <div className="text-[11px] text-red-600 line-clamp-2">{job.error}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
