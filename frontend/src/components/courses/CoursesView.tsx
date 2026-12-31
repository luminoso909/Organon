import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  FolderOpen,
  GraduationCap,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { apiFetch } from "@/api/client";
import { confirmAction } from "@/stores/confirmStore";
import { useCourseStore } from "@/stores/courseStore";
import type { ArchivedCourseItem, Course, CourseDifficulty } from "@/types/api";

const DIFFICULTY_TEXT: Record<CourseDifficulty, string> = {
  beginner: "入门",
  intermediate: "进阶",
  research: "研究",
};

interface CoursesViewProps {
  courses: Course[];
  onSelectCourse: (courseId: string) => void;
  onCreateCourseClick: () => void;
}

export function CoursesView({
  courses,
  onSelectCourse,
  onCreateCourseClick,
}: CoursesViewProps) {
  const refreshCoursesFromDisk = useCourseStore((s) => s.refreshCoursesFromDisk);
  const openLocalFolder = useCourseStore((s) => s.openLocalFolder);

  const [search, setSearch] = useState("");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [selectedDifficulty, setSelectedDifficulty] = useState<CourseDifficulty | "all">("all");
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [archives, setArchives] = useState<ArchivedCourseItem[]>([]);
  const [restoringFile, setRestoringFile] = useState<string | null>(null);

  const loadArchives = useCallback(async () => {
    try {
      const list = await apiFetch<ArchivedCourseItem[]>("/api/courses/archives");
      setArchives(list);
    } catch {
      // Ignore archive probe errors
    }
  }, []);

  useEffect(() => {
    void loadArchives();
  }, [loadArchives, courses.length]);

  const handleRestoreArchive = async (item: ArchivedCourseItem) => {
    setRestoringFile(item.filename);
    setNotice(null);
    try {
      await apiFetch(`/api/courses/archives/${encodeURIComponent(item.filename)}/restore`, {
        method: "POST",
      });
      await Promise.all([
        useCourseStore.getState().loadCourses(),
        useCourseStore.getState().loadQuestions(),
        loadArchives(),
      ]);
      setNotice({ ok: true, text: `已从归档包解压还原「${item.title}」` });
    } catch (err) {
      setNotice({ ok: false, text: String(err) });
    } finally {
      setRestoringFile(null);
    }
  };

  const handleDeleteArchive = async (item: ArchivedCourseItem) => {
    const ok = await confirmAction({
      title: `永久删除归档「${item.title}」`,
      description: `确认永久删除压缩包 ${item.filename}？删除后无法恢复。`,
      confirmLabel: "永久删除",
      danger: true,
    });
    if (!ok) return;
    setNotice(null);
    try {
      await apiFetch(`/api/courses/archives/${encodeURIComponent(item.filename)}`, {
        method: "DELETE",
      });
      await loadArchives();
      setNotice({ ok: true, text: `已删除归档压缩包「${item.title}」` });
    } catch (err) {
      setNotice({ ok: false, text: String(err) });
    }
  };

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of courses) {
      for (const t of c.tags ?? []) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries());
  }, [courses]);

  const filteredCourses = useMemo(() => {
    const q = search.trim().toLowerCase();
    return courses.filter((c) => {
      if (selectedTag && !(c.tags ?? []).includes(selectedTag)) return false;
      if (selectedDifficulty !== "all" && (c.difficulty ?? "intermediate") !== selectedDifficulty) {
        return false;
      }
      if (!q) return true;
      const hay = `${c.title} ${c.brief ?? ""} ${(c.tags ?? []).join(" ")}`.toLowerCase();
      return hay.includes(q);
    });
  }, [courses, search, selectedTag, selectedDifficulty]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setNotice(null);
    try {
      const res = await refreshCoursesFromDisk();
      setNotice({
        ok: true,
        text: `课程已同步本地目录（导入 ${res.imported_count}，更新 ${res.updated_count}，清理失效 ${res.removed_count}）`,
      });
    } catch (err) {
      setNotice({ ok: false, text: String(err) });
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenFolder = async (
    e: React.MouseEvent,
    type: "courses_root" | "course",
    id?: string
  ) => {
    e.stopPropagation();
    setNotice(null);
    try {
      await openLocalFolder(type, id);
    } catch (err) {
      setNotice({ ok: false, text: String(err) });
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-8">
      <div className="org-content-container space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <GraduationCap className="w-5 h-5 shrink-0" style={{ color: "var(--org-accent)" }} />
            <h1 className="text-lg font-semibold">课程</h1>
            <span
              className="text-xs font-mono px-2 py-0.5 rounded-full"
              style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
            >
              {courses.length}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={(e) => handleOpenFolder(e, "courses_root")}
              title="打开课程目录"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
              style={{ color: "var(--org-fg)" }}
            >
              <FolderOpen className="w-4 h-4" />
            </button>
            <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              title="刷新同步本地目录"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] disabled:opacity-50"
              style={{ color: "var(--org-fg)" }}
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>
            <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
            <button
              type="button"
              onClick={onCreateCourseClick}
              title="新建课程"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
              style={{ color: "var(--org-accent)" }}
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        </div>

        {notice && (
          <div
            className="text-sm px-4 py-2.5 rounded-xl border"
            style={{
              background: notice.ok ? "var(--org-accent-soft)" : "rgba(239, 68, 68, 0.08)",
              borderColor: notice.ok ? "var(--org-accent-ring)" : "#FCA5A5",
              color: notice.ok ? "var(--org-accent)" : "#DC2626",
            }}
          >
            {notice.text}
          </div>
        )}

        {/* Search & Filters */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search
                className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: "var(--org-muted)" }}
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索课程名称、简介或标签..."
                className="w-full pl-9 pr-3 py-1.5 rounded-lg border text-sm focus:outline-none focus:border-[var(--org-accent)]"
                style={{ background: "var(--org-surface)" }}
              />
            </div>

            <div className="flex items-center gap-1">
              {(["all", "beginner", "intermediate", "research"] as const).map((diff) => {
                const active = selectedDifficulty === diff;
                const label = diff === "all" ? "全部难度" : DIFFICULTY_TEXT[diff];
                return (
                  <button
                    key={diff}
                    type="button"
                    onClick={() => setSelectedDifficulty(diff)}
                    className="text-xs px-2.5 py-1.5 rounded-lg border cursor-pointer transition-colors"
                    style={{
                      background: active ? "var(--org-accent-soft)" : "var(--org-surface)",
                      borderColor: active ? "var(--org-accent)" : "var(--org-border)",
                      color: active ? "var(--org-accent)" : "var(--org-muted)",
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {allTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedTag(null)}
                className="text-xs px-2.5 py-1 rounded-full border cursor-pointer transition-colors"
                style={{
                  background: selectedTag === null ? "var(--org-accent-soft)" : "var(--org-surface)",
                  borderColor: selectedTag === null ? "var(--org-accent)" : "var(--org-border)",
                  color: selectedTag === null ? "var(--org-accent)" : "var(--org-muted)",
                }}
              >
                全部标签 ({courses.length})
              </button>
              {allTags.map(([tag, count]) => {
                const active = selectedTag === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setSelectedTag(active ? null : tag)}
                    className="text-xs px-2.5 py-1 rounded-full border cursor-pointer transition-colors"
                    style={{
                      background: active ? "var(--org-accent-soft)" : "var(--org-surface)",
                      borderColor: active ? "var(--org-accent)" : "var(--org-border)",
                      color: active ? "var(--org-accent)" : "var(--org-fg)",
                    }}
                  >
                    #{tag} ({count})
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Course List */}
        {courses.length === 0 ? (
          <div
            className="rounded-2xl border px-6 py-12 text-center space-y-3"
            style={{ background: "var(--org-surface)" }}
          >
            <div className="text-sm" style={{ color: "var(--org-muted)" }}>
              还没有任何课程，点击上方「新建课程」开始规划你的第一门课程。
            </div>
            <button
              type="button"
              onClick={onCreateCourseClick}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium cursor-pointer"
              style={{
                background: "var(--org-accent)",
                color: "var(--org-accent-fg)",
              }}
            >
              <Plus className="w-4 h-4" />
              新建课程
            </button>
          </div>
        ) : filteredCourses.length === 0 ? (
          <div
            className="rounded-2xl border px-6 py-10 text-center text-sm"
            style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
          >
            没有符合当前筛选条件的课程。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3">
            {filteredCourses.map((c) => {
              const readyCount = c.chapters.filter((ch) => ch.status === "ready").length;
              return (
                <div
                  key={c.id}
                  onClick={() => onSelectCourse(c.id)}
                  className="rounded-xl border px-4 py-3.5 flex items-center justify-between gap-4 cursor-pointer transition-colors hover:border-[var(--org-accent)] hover:bg-[var(--org-hover)]"
                  style={{ background: "var(--org-surface)" }}
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm font-semibold truncate">{c.title}</span>
                      <span
                        className="text-[11px] px-2 py-0.5 rounded-full shrink-0"
                        style={{
                          background: "var(--org-surface-subtle)",
                          color: "var(--org-muted)",
                        }}
                      >
                        {DIFFICULTY_TEXT[c.difficulty ?? "intermediate"]}
                      </span>
                      <span
                        className="text-[11px] px-2 py-0.5 rounded-full shrink-0"
                        style={{
                          background:
                            c.outline_status === "confirmed"
                              ? "var(--org-accent-soft)"
                              : "var(--org-surface-subtle)",
                          color:
                            c.outline_status === "confirmed"
                              ? "var(--org-accent)"
                              : "var(--org-muted)",
                        }}
                      >
                        {c.outline_status === "confirmed" ? "已规划" : "草稿"}
                      </span>
                    </div>

                    {c.brief && (
                      <div className="text-xs line-clamp-2" style={{ color: "var(--org-muted)" }}>
                        {c.brief}
                      </div>
                    )}

                    {(c.tags ?? []).length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {(c.tags ?? []).map((tag) => (
                          <span
                            key={tag}
                            className="text-[11px] px-2 py-0.5 rounded-full"
                            style={{
                              background: "var(--org-accent-soft)",
                              color: "var(--org-accent)",
                            }}
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right text-xs" style={{ color: "var(--org-muted)" }}>
                      <div>
                        已生成 {readyCount}/{c.chapters.length} 章
                      </div>
                      <div className="text-[11px] opacity-80">
                        {c.mounted_category_ids.length} 类知识库
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleOpenFolder(e, "course", c.id)}
                      title="打开课程目录"
                      className="p-1.5 rounded-lg border cursor-pointer hover:border-[var(--org-accent)]"
                      style={{ background: "var(--org-surface-subtle)" }}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Archived Projects (.zip bundles in archives/) — always expanded, compact single-row strip */}
        {archives.length > 0 && (
          <section
            className="rounded-xl border overflow-hidden"
            style={{ background: "var(--org-surface)" }}
          >
            <div
              className="px-4 py-2 border-b flex items-center justify-between gap-2 text-xs font-semibold"
              style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
            >
              <span className="inline-flex items-center gap-1.5">
                <Archive className="w-3.5 h-3.5" />
                <span>已归档 ({archives.length})</span>
              </span>
              <button
                type="button"
                onClick={() => void openLocalFolder("archives_root")}
                title="打开归档目录"
                className="p-1 rounded hover:bg-[var(--org-hover)] cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="divide-y">
              {archives.map((item) => (
                <div
                  key={item.filename}
                  className="px-4 py-2 flex items-center justify-between gap-3 text-xs hover:bg-[var(--org-hover)] transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <Archive className="w-3.5 h-3.5 shrink-0 opacity-60" />
                    <span className="font-medium truncate">{item.title}</span>
                    <span className="shrink-0" style={{ color: "var(--org-muted)" }}>
                      {item.chapter_count} 章 · {item.question_count} 题 ·{" "}
                      {(item.size_bytes / 1024).toFixed(1)} KB
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={restoringFile === item.filename}
                      onClick={() => void handleRestoreArchive(item)}
                      title="解压还原"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-50"
                      style={{ background: "var(--org-surface)" }}
                    >
                      {restoringFile === item.filename ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <ArchiveRestore
                          className="w-3 h-3"
                          style={{ color: "var(--org-accent)" }}
                        />
                      )}
                      <span>还原</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteArchive(item)}
                      title="永久删除归档"
                      className="p-1 rounded-lg cursor-pointer opacity-60 hover:opacity-100 hover:text-red-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
