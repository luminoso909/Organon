import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  CheckSquare,
  Database,
  FileText,
  FolderOpen,
  FolderPlus,
  Globe,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Square,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { apiFetch } from "@/api/client";
import { confirmAction } from "@/stores/confirmStore";
import { useCourseStore } from "@/stores/courseStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import type { KBSearchHit, SourceDocument } from "@/types/api";

interface KnowledgeBaseViewProps {
  onDocumentsChanged?: () => void;
}

export function KnowledgeBaseView({ onDocumentsChanged }: KnowledgeBaseViewProps) {
  const kbDocs = useCourseStore((s) => s.kbDocs);
  const kbCategories = useCourseStore((s) => s.kbCategories);
  const loadKBDocs = useCourseStore((s) => s.loadKBDocs);
  const loadKBCategories = useCourseStore((s) => s.loadKBCategories);
  const createKBCategory = useCourseStore((s) => s.createKBCategory);
  const updateKBCategory = useCourseStore((s) => s.updateKBCategory);
  const deleteKBCategory = useCourseStore((s) => s.deleteKBCategory);
  const assignDocCategory = useCourseStore((s) => s.assignDocCategory);
  const refreshKBFromDisk = useCourseStore((s) => s.refreshKBFromDisk);
  const openLocalFolder = useCourseStore((s) => s.openLocalFolder);
  const openTab = useWorkspaceStore((s) => s.openTab);

  const openDocumentReader = (doc: SourceDocument) => {
    openTab({
      id: `kb-doc:${doc.id}`,
      kind: "kb-doc",
      title: doc.title,
      docId: doc.id,
    });
  };

  const [refreshingKB, setRefreshingKB] = useState(false);

  const [filterCatId, setFilterCatId] = useState<string>("__all__");
  const [uploadTargetCatId, setUploadTargetCatId] = useState<string>("");
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [selectedDocIds, setSelectedDocIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);

  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [webUrl, setWebUrl] = useState("");
  const [importingUrl, setImportingUrl] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Category CRUD inline state
  const [newCatName, setNewCatName] = useState("");
  const [catError, setCatError] = useState<string | null>(null);
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingCatName, setEditingCatName] = useState("");

  // Category-scoped RAG search test
  const [query, setQuery] = useState("");
  const [scopeCatIds, setScopeCatIds] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<KBSearchHit[]>([]);
  const [lastSearchedQuery, setLastSearchedQuery] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    loadKBCategories().catch(() => {});
    loadKBDocs().catch(() => {});
  }, [loadKBCategories, loadKBDocs]);

  const uncategorizedCount = kbDocs.filter((d) => !d.category_id).length;

  const visibleDocs = kbDocs.filter((d) => {
    if (filterCatId === "__all__") return true;
    if (filterCatId === "__uncategorized__") return !d.category_id;
    return d.category_id === filterCatId;
  });

  useEffect(() => {
    if (visibleDocs.length === 0) {
      if (selectedDocId !== null) setSelectedDocId(null);
    } else if (!selectedDocId || !visibleDocs.some((d) => d.id === selectedDocId)) {
      setSelectedDocId(visibleDocs[0].id);
    }
  }, [visibleDocs, selectedDocId]);

  useEffect(() => {
    setHits([]);
    setLastSearchedQuery(null);
  }, [filterCatId]);

  useEffect(() => {
    setSelectedDocIds((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set(kbDocs.map((d) => d.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [kbDocs]);

  const hasAnySelectedDoc = selectedDocIds.size > 0;

  const handleToggleSelectAllOrNoneDocs = () => {
    if (hasAnySelectedDoc) {
      setSelectedDocIds(new Set());
    } else {
      setSelectedDocIds(new Set(visibleDocs.map((d) => d.id)));
    }
  };

  const handleToggleOneDoc = (docId: string) => {
    setSelectedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  };

  const handleBatchAssignCategory = async (catId: string | null) => {
    const ids = Array.from(selectedDocIds);
    if (ids.length === 0) return;
    setBatchBusy(true);
    setUploadError(null);
    try {
      for (const id of ids) {
        await assignDocCategory(id, catId);
      }
      setSelectedDocIds(new Set());
    } catch (err) {
      setUploadError(String(err));
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchDeleteDocs = async () => {
    const ids = Array.from(selectedDocIds);
    if (ids.length === 0) return;
    const ok = await confirmAction({
      title: "批量删除知识库文档",
      description: `确认永久删除已勾选的 ${ids.length} 份资料及其本地文件与向量索引？此操作不可撤销。`,
      confirmLabel: `删除这 ${ids.length} 份`,
      danger: true,
    });
    if (!ok) return;
    setBatchBusy(true);
    setUploadError(null);
    try {
      for (const id of ids) {
        await apiFetch(`/api/kb/documents/${encodeURIComponent(id)}`, { method: "DELETE" });
      }
      if (selectedDocId && ids.includes(selectedDocId)) setSelectedDocId(null);
      setSelectedDocIds(new Set());
      await Promise.all([loadKBDocs(), loadKBCategories()]);
      onDocumentsChanged?.();
    } catch (err) {
      setUploadError(String(err));
    } finally {
      setBatchBusy(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter((f) =>
      /\.(pdf|md|markdown|txt|epub|azw3|mobi)$/i.test(f.name)
    );
    if (files.length === 0) {
      setUploadError(
        "仅支持上传 PDF、Markdown (.md)、文本 (.txt) 或电子书 (.epub / .azw3 / .mobi) 文件"
      );
      return;
    }
    setUploading(true);
    setUploadError(null);
    setUploadNotice(null);
    let lastCreated: SourceDocument | null = null;
    try {
      const targetCat =
        uploadTargetCatId ||
        (filterCatId !== "__all__" && filterCatId !== "__uncategorized__" ? filterCatId : "");
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        setUploadNotice(`正在解析与建索引 (${i + 1}/${files.length}): ${f.name}`);
        const form = new FormData();
        form.append("file", f);
        if (targetCat) {
          form.append("category_id", targetCat);
        }
        lastCreated = await apiFetch<SourceDocument>("/api/kb/upload", {
          method: "POST",
          body: form,
        });
      }
      await Promise.all([loadKBDocs(), loadKBCategories()]);
      if (lastCreated) setSelectedDocId(lastCreated.id);
      setUploadNotice(
        `已完成 ${files.length} 份文件入库${
          targetCat ? "" : "（当前为未分类，请归类后供课程 RAG 引用）"
        }`
      );
      onDocumentsChanged?.();
    } catch (err) {
      setUploadNotice(null);
      setUploadError(String(err));
    } finally {
      setUploading(false);
    }
  };

  const handleImportWebpage = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = webUrl.trim();
    if (!url) return;
    setImportingUrl(true);
    setUploadError(null);
    setUploadNotice(null);
    try {
      const targetCat =
        uploadTargetCatId ||
        (filterCatId !== "__all__" && filterCatId !== "__uncategorized__" ? filterCatId : "");
      const created = await apiFetch<SourceDocument>("/api/kb/import-url", {
        method: "POST",
        body: JSON.stringify({
          url,
          category_id: targetCat || null,
        }),
      });
      await Promise.all([loadKBDocs(), loadKBCategories()]);
      setSelectedDocId(created.id);
      setWebUrl("");
      setUploadNotice(`已抓取网页并归档入库：「${created.title}」`);
      onDocumentsChanged?.();
    } catch (err) {
      setUploadError(String(err));
    } finally {
      setImportingUrl(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleUploadFiles(e.dataTransfer.files);
    }
  };

  const formatCategoryError = (err: unknown): string => {
    const msg = String(err);
    if (msg.includes("405") || msg.includes("404")) {
      return "检测到后端服务尚未重启以加载最新分类接口，请在终端按 Ctrl+C 停止后重新运行 uv run organon，再刷新页面。";
    }
    return msg;
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newCatName.trim();
    if (!trimmed) return;
    setCatError(null);
    try {
      const created = await createKBCategory(trimmed);
      setNewCatName("");
      setFilterCatId(created.id);
      setUploadTargetCatId(created.id);
    } catch (err) {
      setCatError(formatCategoryError(err));
    }
  };

  const handleRenameCategory = async (catId: string) => {
    const trimmed = editingCatName.trim();
    if (!trimmed) {
      setEditingCatId(null);
      return;
    }
    setCatError(null);
    try {
      await updateKBCategory(catId, trimmed);
      setEditingCatId(null);
    } catch (err) {
      setCatError(formatCategoryError(err));
    }
  };

  const handleDeleteCategory = async (catId: string) => {
    const target = kbCategories.find((c) => c.id === catId);
    const ok = await confirmAction({
      title: "删除知识库分类",
      description: `确认删除分类「${target?.name ?? catId}」？该分类下的文档不会被删除，但会变为「未分类」且从已挂载课程中移除引用。`,
      confirmLabel: "确认删除分类",
      danger: true,
    });
    if (!ok) return;
    await deleteKBCategory(catId);
    if (filterCatId === catId) setFilterCatId("__all__");
    if (uploadTargetCatId === catId) setUploadTargetCatId("");
    setScopeCatIds((prev) => prev.filter((id) => id !== catId));
  };

  const handleDeleteDoc = async (docId: string) => {
    const target = kbDocs.find((d) => d.id === docId);
    const ok = await confirmAction({
      title: "删除知识库文档",
      description: `确认永久删除「${target?.title ?? docId}」及其本地文件与向量索引？此操作不可撤销。`,
      confirmLabel: "确认删除文档",
      danger: true,
    });
    if (!ok) return;
    await apiFetch(`/api/kb/documents/${encodeURIComponent(docId)}`, { method: "DELETE" });
    if (selectedDocId === docId) setSelectedDocId(null);
    await Promise.all([loadKBDocs(), loadKBCategories()]);
    onDocumentsChanged?.();
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    setSearching(true);
    try {
      const res = await apiFetch<{ hits: KBSearchHit[] }>("/api/kb/search", {
        method: "POST",
        body: JSON.stringify({
          query: trimmed,
          category_ids: scopeCatIds.length > 0 ? scopeCatIds : null,
          top_k: 8,
        }),
      });
      setHits(res.hits);
      setLastSearchedQuery(trimmed);
    } finally {
      setSearching(false);
    }
  };

  const handleClearSearch = () => {
    setQuery("");
    setHits([]);
    setLastSearchedQuery(null);
  };

  const toggleScopeCat = (id: string) => {
    setScopeCatIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleRefreshKB = async () => {
    setRefreshingKB(true);
    setUploadError(null);
    setUploadNotice(null);
    try {
      const res = await refreshKBFromDisk();
      setUploadNotice(
        `知识库已同步本地目录（导入 ${res.imported_count} 项，更新路径 ${res.updated_count} 项，清理失效 ${res.removed_count} 项）`
      );
      onDocumentsChanged?.();
    } catch (err) {
      setUploadError(String(err));
    } finally {
      setRefreshingKB(false);
    }
  };

  const handleOpenDocFolder = async (docId: string) => {
    setUploadError(null);
    try {
      await openLocalFolder("kb", docId);
    } catch (err) {
      setUploadError(String(err));
    }
  };

  const handleOpenKBRoot = async () => {
    setUploadError(null);
    try {
      await openLocalFolder("kb_root");
    } catch (err) {
      setUploadError(String(err));
    }
  };

  const handleAssignCategory = async (docId: string, catId: string | null) => {
    setUploadError(null);
    try {
      await assignDocCategory(docId, catId);
    } catch (err) {
      setUploadError(String(err));
    }
  };

  const selectedDoc = kbDocs.find((d) => d.id === selectedDocId) ?? null;

  return (
    <div className="h-full overflow-y-auto px-6 py-8">
      <div className="org-content-container space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <Database className="w-5 h-5 shrink-0" style={{ color: "var(--org-accent)" }} />
            <h1 className="text-lg font-semibold">知识库</h1>
            <span
              className="text-xs font-mono px-2 py-0.5 rounded-full"
              style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
            >
              {kbDocs.length}
            </span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleOpenKBRoot}
              title="打开知识库目录"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)]"
              style={{ color: "var(--org-fg)" }}
            >
              <FolderOpen className="w-4 h-4" />
            </button>
            <span className="h-3.5 w-px shrink-0" style={{ background: "var(--org-border)" }} />
            <button
              type="button"
              onClick={handleRefreshKB}
              disabled={refreshingKB}
              title="刷新同步本地目录"
              className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] disabled:opacity-50"
              style={{ color: "var(--org-fg)" }}
            >
              <RefreshCw className={`w-4 h-4 ${refreshingKB ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Drag & Drop Upload Zone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className="rounded-2xl border-2 border-dashed p-6 transition-all flex flex-col sm:flex-row items-center justify-between gap-4"
          style={{
            background: dragging ? "var(--org-accent-soft)" : "var(--org-surface-subtle)",
            borderColor: dragging ? "var(--org-accent)" : "var(--org-border-strong)",
          }}
        >
          <div className="flex items-center gap-3.5">
            <div
              className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
              style={{ background: "var(--org-surface)", color: "var(--org-accent)" }}
            >
              {uploading ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <UploadCloud className="w-5 h-5" />
              )}
            </div>
            <div className="text-sm font-semibold">
              {dragging
                ? "松开上传"
                : "拖拽 PDF / Markdown / EPUB / AZW3 / MOBI 到此处上传"}
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <select
              value={uploadTargetCatId}
              onChange={(e) => setUploadTargetCatId(e.target.value)}
              className="px-3 py-2 rounded-lg border text-sm outline-none cursor-pointer"
              style={{ background: "var(--org-surface)" }}
              title="选择类别"
            >
              <option value="">未分类</option>
              {kbCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.md,.markdown,.txt,.epub,.azw3,.mobi"
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  handleUploadFiles(e.target.files);
                }
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium cursor-pointer disabled:opacity-60"
              style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
            >
              选择文件
            </button>
          </div>
        </div>

        {/* Webpage URL Archive & RAG Ingest */}
        <form
          onSubmit={handleImportWebpage}
          className="rounded-xl border px-4 py-2.5 flex flex-wrap items-center gap-2.5"
          style={{ background: "var(--org-surface)" }}
        >
          <Globe className="w-4 h-4 shrink-0" style={{ color: "var(--org-accent)" }} />
          <input
            type="url"
            value={webUrl}
            onChange={(e) => setWebUrl(e.target.value)}
            placeholder="输入网页 URL（http/https），自动提取正文归档为 Markdown 并入库检索..."
            className="flex-1 min-w-[220px] bg-transparent text-sm outline-none"
          />
          <button
            type="submit"
            disabled={importingUrl || !webUrl.trim()}
            className="px-3.5 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-45 shrink-0"
            style={{ background: "var(--org-surface-subtle)" }}
          >
            {importingUrl && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {importingUrl ? "抓取中..." : "抓取网页入库"}
          </button>
        </form>

        {uploadNotice && (
          <div
            className="text-sm px-4 py-2.5 rounded-xl border"
            style={{
              background: "var(--org-accent-soft)",
              borderColor: "var(--org-accent-ring)",
              color: "var(--org-accent)",
            }}
          >
            {uploadNotice}
          </div>
        )}
        {uploadError && (
          <div className="text-sm px-4 py-2.5 rounded-xl border border-red-300 text-red-600 bg-red-50/50">
            {uploadError}
          </div>
        )}

        {/* Categories Manager Strip */}
        <section
          className="rounded-xl border p-4 space-y-3"
          style={{ background: "var(--org-surface)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <FolderOpen className="w-4 h-4" style={{ color: "var(--org-accent)" }} />
              类别 ({kbCategories.length})
            </div>
            <form onSubmit={handleCreateCategory} className="flex items-center gap-2">
              <input
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                placeholder="输入新类别名"
                className="w-56 px-3 py-1.5 rounded-lg border text-sm outline-none focus:border-[var(--org-accent)]"
                style={{ background: "var(--org-surface-subtle)" }}
              />
              <button
                type="submit"
                disabled={!newCatName.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-medium cursor-pointer disabled:opacity-50"
                style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
              >
                <FolderPlus className="w-4 h-4" />
                新建类别
              </button>
            </form>
          </div>

          {catError && (
            <div className="text-sm px-3.5 py-2 rounded-lg border border-red-300 text-red-600 bg-red-50/50">
              {catError}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setFilterCatId("__all__")}
              className="px-3.5 py-1.5 rounded-lg border text-sm font-medium cursor-pointer transition-colors"
              style={{
                background:
                  filterCatId === "__all__" ? "var(--org-accent-soft)" : "var(--org-surface-subtle)",
                borderColor:
                  filterCatId === "__all__" ? "var(--org-accent)" : "var(--org-border)",
                color: filterCatId === "__all__" ? "var(--org-accent)" : "var(--org-fg)",
              }}
            >
              全部文件 ({kbDocs.length})
            </button>

            <button
              type="button"
              onClick={() => setFilterCatId("__uncategorized__")}
              className="px-3.5 py-1.5 rounded-lg border text-sm font-medium cursor-pointer transition-colors"
              style={{
                background:
                  filterCatId === "__uncategorized__"
                    ? "var(--org-accent-soft)"
                    : "var(--org-surface-subtle)",
                borderColor:
                  filterCatId === "__uncategorized__"
                    ? "var(--org-accent)"
                    : "var(--org-border)",
                color:
                  filterCatId === "__uncategorized__" ? "var(--org-accent)" : "var(--org-muted)",
              }}
            >
              未分类 ({uncategorizedCount})
            </button>

            {kbCategories.map((cat) => {
              const active = filterCatId === cat.id;
              const isEditing = editingCatId === cat.id;
              return (
                <div
                  key={cat.id}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-sm transition-colors"
                  style={{
                    background: active ? "var(--org-accent-soft)" : "var(--org-surface-subtle)",
                    borderColor: active ? "var(--org-accent)" : "var(--org-border)",
                    color: active ? "var(--org-accent)" : "var(--org-fg)",
                  }}
                >
                  {isEditing ? (
                    <>
                      <input
                        autoFocus
                        value={editingCatName}
                        onChange={(e) => setEditingCatName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleRenameCategory(cat.id);
                          if (e.key === "Escape") setEditingCatId(null);
                        }}
                        className="w-28 px-1.5 py-0.5 rounded border text-sm outline-none"
                        style={{ background: "var(--org-surface)", color: "var(--org-fg)" }}
                      />
                      <button
                        type="button"
                        onClick={() => handleRenameCategory(cat.id)}
                        className="p-0.5 cursor-pointer"
                        title="确认改名"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingCatId(null)}
                        className="p-0.5 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setFilterCatId(cat.id);
                          setUploadTargetCatId(cat.id);
                        }}
                        className="font-medium cursor-pointer"
                      >
                        {cat.name} ({cat.doc_count})
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCatId(cat.id);
                          setEditingCatName(cat.name);
                        }}
                        className="p-0.5 opacity-60 hover:opacity-100 cursor-pointer"
                        title="重命名类别"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteCategory(cat.id)}
                        className="p-0.5 opacity-60 hover:opacity-100 cursor-pointer"
                        title="删除"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Category-Scoped Hybrid Retrieval Verification */}
        <section
          className="rounded-xl border p-4 space-y-3"
          style={{ background: "var(--org-surface)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">按类别混合检索验证</h2>
            <div className="flex flex-wrap gap-1.5">
              {kbCategories.map((cat) => {
                const selected = scopeCatIds.includes(cat.id);
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => toggleScopeCat(cat.id)}
                    className="text-xs px-2.5 py-1 rounded-full border cursor-pointer"
                    style={{
                      background: selected
                        ? "var(--org-accent-soft)"
                        : "var(--org-surface-subtle)",
                      borderColor: selected ? "var(--org-accent)" : "var(--org-border)",
                      color: selected ? "var(--org-accent)" : "var(--org-muted)",
                    }}
                  >
                    {selected ? "✓ " : ""}
                    {cat.name}
                  </button>
                );
              })}
            </div>
          </div>

          <form onSubmit={handleSearch} className="flex gap-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="输入定理名、公式概念或问题进行检索..."
              className="flex-1 px-3.5 py-2 rounded-lg border text-sm outline-none focus:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface-subtle)" }}
            />
            <button
              type="submit"
              disabled={searching}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium cursor-pointer"
              style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
            >
              {searching ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Search className="w-4 h-4" />
              )}
              检索
            </button>
          </form>

          {lastSearchedQuery && !searching && hits.length === 0 && (
            <div
              className="rounded-lg border border-dashed px-4 py-5 flex flex-wrap items-center justify-between gap-3 text-xs"
              style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
            >
              <span>
                未找到与「<strong style={{ color: "var(--org-fg)" }}>{lastSearchedQuery}</strong>」相关的知识库片段。
              </span>
              <button
                type="button"
                onClick={handleClearSearch}
                className="px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)]"
                style={{ background: "var(--org-surface)", color: "var(--org-fg)" }}
              >
                清除检索
              </button>
            </div>
          )}

          {hits.length > 0 && (
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between text-xs" style={{ color: "var(--org-muted)" }}>
                <span>
                  共检索到 <strong style={{ color: "var(--org-fg)" }}>{hits.length}</strong> 条相关片段
                </span>
                <button
                  type="button"
                  onClick={handleClearSearch}
                  className="text-xs cursor-pointer hover:underline"
                  style={{ color: "var(--org-accent)" }}
                >
                  清除结果
                </button>
              </div>
              {hits.map((h) => (
                <div
                  key={h.chunk_id}
                  className="p-3.5 rounded-lg border text-xs space-y-1.5"
                  style={{ background: "var(--org-surface-subtle)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold truncate">
                      [{h.category_name}] {h.doc_title} · p.{h.page_start}
                      {h.page_end !== h.page_start ? `-${h.page_end}` : ""}
                      {h.heading_path ? ` · ${h.heading_path}` : ""}
                    </div>
                    <span
                      className="font-mono text-[11px] px-2 py-0.5 rounded-full shrink-0"
                      style={{
                        background: "var(--org-accent-soft)",
                        color: "var(--org-accent)",
                      }}
                    >
                      {h.match_source} · {h.score.toFixed(4)}
                    </span>
                  </div>
                  <p
                    className="leading-relaxed whitespace-pre-wrap line-clamp-4"
                    style={{ color: "var(--org-muted)" }}
                  >
                    {h.content}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Documents List + TOC Viewer */}
        <div className="grid grid-cols-12 gap-4">
          <div
            className="col-span-9 rounded-xl border overflow-hidden"
            style={{ background: "var(--org-surface)" }}
          >
            <div
              className="px-4 py-2.5 border-b text-sm font-semibold flex flex-wrap items-center justify-between gap-2"
              style={{ background: "var(--org-surface-subtle)" }}
            >
              <div className="flex items-center gap-2.5">
                <span>资料列表 ({visibleDocs.length})</span>
                {visibleDocs.length > 0 && (
                  <button
                    type="button"
                    onClick={handleToggleSelectAllOrNoneDocs}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer transition-colors hover:border-[var(--org-accent)]"
                    style={{
                      background: hasAnySelectedDoc
                        ? "var(--org-accent-soft)"
                        : "var(--org-surface)",
                      borderColor: hasAnySelectedDoc
                        ? "var(--org-accent-ring)"
                        : "var(--org-border)",
                      color: hasAnySelectedDoc ? "var(--org-accent)" : "var(--org-fg)",
                    }}
                  >
                    {hasAnySelectedDoc ? (
                      <CheckSquare className="w-3.5 h-3.5" />
                    ) : (
                      <Square className="w-3.5 h-3.5" />
                    )}
                    <span>{hasAnySelectedDoc ? "全不选" : "全选"}</span>
                  </button>
                )}
                {hasAnySelectedDoc && (
                  <span className="font-mono text-xs font-normal" style={{ color: "var(--org-accent)" }}>
                    已选 {selectedDocIds.size}
                  </span>
                )}
              </div>

              {hasAnySelectedDoc && (
                <div className="flex items-center gap-1.5">
                  <select
                    disabled={batchBusy}
                    value=""
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return;
                      handleBatchAssignCategory(val === "__none__" ? null : val);
                    }}
                    className="px-2 py-1 rounded-lg border text-xs font-normal outline-none cursor-pointer"
                    style={{ background: "var(--org-surface)", color: "var(--org-fg)" }}
                  >
                    <option value="">批量改类...</option>
                    <option value="__none__">未分类</option>
                    {kbCategories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={batchBusy}
                    onClick={handleBatchDeleteDocs}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-300 text-red-600 text-xs font-medium cursor-pointer hover:bg-red-50/70 disabled:opacity-50"
                    style={{ background: "var(--org-surface)" }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    删除
                  </button>
                </div>
              )}
            </div>
            {visibleDocs.length === 0 ? (
              <div className="p-10 text-center text-sm" style={{ color: "var(--org-muted)" }}>
                暂无资料，可拖拽 PDF / Markdown / EPUB / AZW3 / MOBI 到上方上传
              </div>
            ) : (
              <div className="divide-y min-h-[360px] max-h-[620px] overflow-y-auto">
                {visibleDocs.map((doc) => {
                  const active = doc.id === selectedDocId;
                  const checked = selectedDocIds.has(doc.id);
                  return (
                    <div
                      key={doc.id}
                      onClick={() => setSelectedDocId(doc.id)}
                      onDoubleClick={() => openDocumentReader(doc)}
                      title="双击在标签页内直接阅读文档"
                      className="flex items-center justify-between gap-3 px-4 py-3 cursor-pointer transition-colors"
                      style={{
                        background: active ? "var(--org-accent-soft)" : "transparent",
                      }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleOneDoc(doc.id)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label={`选择资料 ${doc.title}`}
                          className="w-3.5 h-3.5 rounded cursor-pointer shrink-0 accent-[var(--org-accent)]"
                        />
                        <FileText className="w-4 h-4 shrink-0 opacity-70" />
                        <div className="min-w-0">
                          <div className="text-sm font-medium truncate">{doc.title}</div>
                          <div
                            className="text-xs flex items-center gap-2 mt-0.5"
                            style={{ color: "var(--org-muted)" }}
                          >
                            <span>{doc.page_count} 页</span>
                            <span>·</span>
                            <span>{doc.chunk_count} chunks</span>
                            <span>·</span>
                            <span className="font-mono">{doc.embedding_model || "fts-only"}</span>
                            {doc.status === "stale" && (
                              <span style={{ color: "#B45309" }}>更新失败 · 已暂停检索</span>
                            )}
                            {doc.chunk_count === 0 && (
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                                style={{
                                  background: "rgba(217, 119, 6, 0.12)",
                                  color: "#B45309",
                                }}
                                title="该文档未提取到可检索文字（常见于纯扫描图片 PDF），请先 OCR 后重新上传"
                              >
                                无文本层 · 需 OCR
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div
                        className="flex items-center gap-2 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <select
                          value={doc.category_id ?? ""}
                          onChange={(e) =>
                            handleAssignCategory(doc.id, e.target.value ? e.target.value : null)
                          }
                          className="px-2.5 py-1.5 rounded-lg border text-xs outline-none cursor-pointer"
                          style={{
                            background: doc.category_id
                              ? "var(--org-surface)"
                              : "var(--org-surface-subtle)",
                            color: doc.category_id ? "var(--org-fg)" : "var(--org-muted)",
                          }}
                          title="切换类别"
                        >
                          <option value="">未分类</option>
                          {kbCategories.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          onClick={() => openDocumentReader(doc)}
                          title="阅读文档"
                          className="p-1.5 rounded-lg border cursor-pointer hover:border-[var(--org-accent)] transition-colors"
                          style={{
                            background: "var(--org-accent-soft)",
                            borderColor: "var(--org-accent-ring)",
                            color: "var(--org-accent)",
                          }}
                        >
                          <BookOpen className="w-3.5 h-3.5" />
                        </button>

                        <button
                          onClick={() => handleOpenDocFolder(doc.id)}
                          title="打开目录"
                          className="p-1.5 rounded-lg cursor-pointer opacity-70 hover:opacity-100"
                        >
                          <FolderOpen className="w-4 h-4" />
                        </button>

                        <button
                          onClick={() => handleDeleteDoc(doc.id)}
                          title="删除"
                          className="p-1.5 rounded-lg cursor-pointer opacity-60 hover:opacity-100"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Extracted TOC Panel */}
          <div
            className="col-span-3 rounded-xl border overflow-hidden flex flex-col"
            style={{ background: "var(--org-surface)" }}
          >
            <div
              className="px-4 py-3 border-b text-sm font-semibold flex items-center gap-1.5"
              style={{ background: "var(--org-surface-subtle)" }}
            >
              <BookOpen className="w-4 h-4" />
              文档目录树
            </div>
            <div className="p-3.5 min-h-[360px] max-h-[620px] overflow-y-auto text-xs space-y-1.5">
              {!selectedDoc ? (
                <div style={{ color: "var(--org-muted)" }}>
                  {visibleDocs.length === 0 ? "当前分类下暂无资料" : "点击左侧资料查看目录树"}
                </div>
              ) : selectedDoc.status === "stale" ? (
                <div style={{ color: "#B45309" }}>原文件已变更，解析失败。请修复文件后刷新。</div>
              ) : selectedDoc.chunk_count === 0 ? (
                <div style={{ color: "#B45309" }}>
                  该文件未提取到可检索文字（常见于纯扫描版 PDF，文件内无嵌入文本层），请先 OCR 后重新上传。
                </div>
              ) : selectedDoc.toc.length === 0 ? (
                <div style={{ color: "var(--org-muted)" }}>未检测到显式书签或标题层级</div>
              ) : (
                selectedDoc.toc.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-baseline justify-between gap-2 py-0.5"
                    style={{ paddingLeft: `${Math.max(0, item.level - 1) * 12}px` }}
                  >
                    <span className="truncate">{item.title}</span>
                    <span
                      className="font-mono text-[11px] shrink-0"
                      style={{ color: "var(--org-muted)" }}
                    >
                      p.{item.page}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
