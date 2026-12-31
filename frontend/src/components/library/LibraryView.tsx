import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  FileText,
  FolderOpen,
  FolderPlus,
  Library,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Unlink,
  X,
} from "lucide-react";
import { apiFetch } from "@/api/client";
import { alertAction, confirmAction } from "@/stores/confirmStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import type { LibraryFolder, LibraryItem, LibraryState } from "@/types/api";

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function LibraryView() {
  const openTab = useWorkspaceStore((s) => s.openTab);

  const [state, setState] = useState<LibraryState>({
    library_dir: "",
    folders: [],
    items: [],
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [addingFolder, setAddingFolder] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [folderPathInput, setFolderPathInput] = useState("");
  const [folderNameInput, setFolderNameInput] = useState("");
  const [savingFolder, setSavingFolder] = useState(false);

  const [search, setSearch] = useState("");
  const [extFilter, setExtFilter] = useState<string>("__all__");
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");

  const loadLibrary = useCallback(async () => {
    setError(null);
    try {
      const data = await apiFetch<LibraryState>("/api/library");
      setState(data);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLibrary();
  }, [loadLibrary]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    setNotice(null);
    try {
      const data = await apiFetch<LibraryState>("/api/library/refresh", { method: "POST" });
      setState(data);
      const validCount = data.items.filter((i) => i.exists).length;
      const missingCount = data.items.length - validCount;
      setNotice(
        `已完成重新扫描：共 ${data.items.length} 个文件` +
          (missingCount > 0 ? `（其中 ${missingCount} 个已失效）` : "")
      );
    } catch (err) {
      setError(String(err));
    } finally {
      setRefreshing(false);
    }
  };

  const handlePickNativeFolder = async () => {
    setPickingFolder(true);
    setError(null);
    setNotice(null);
    try {
      const picked = await apiFetch<{ cancelled: boolean; path: string }>("/api/fs/pick-folder", {
        method: "POST",
      });
      if (picked.cancelled || !picked.path) return;
      const data = await apiFetch<LibraryState>("/api/library/folders", {
        method: "POST",
        body: JSON.stringify({ path: picked.path, name: "" }),
      });
      setState(data);
      setAddingFolder(false);
      setNotice(`已链接文件夹并解包扫描，共索引 ${data.items.length} 个文档文件。`);
    } catch (err) {
      setError(String(err));
      setAddingFolder(true);
    } finally {
      setPickingFolder(false);
    }
  };

  const handleAddFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const path = folderPathInput.trim();
    if (!path) return;
    setSavingFolder(true);
    setError(null);
    setNotice(null);
    try {
      const data = await apiFetch<LibraryState>("/api/library/folders", {
        method: "POST",
        body: JSON.stringify({ path, name: folderNameInput.trim() }),
      });
      setState(data);
      setFolderPathInput("");
      setFolderNameInput("");
      setAddingFolder(false);
      setNotice(`已链接文件夹并解包扫描，共索引 ${data.items.length} 个文档文件。`);
    } catch (err) {
      setError(String(err));
    } finally {
      setSavingFolder(false);
    }
  };

  const handleUnlinkFolder = async (folder: LibraryFolder) => {
    const ok = await confirmAction({
      title: `解除链接「${folder.name}」`,
      description:
        "仅从 Organon 资料库中移除此文件夹链接与索引条目，绝对不会删除或改动你本地磁盘上的任何原文件。",
      confirmLabel: "解除链接",
    });
    if (!ok) return;
    setError(null);
    setNotice(null);
    try {
      const data = await apiFetch<LibraryState>(
        `/api/library/folders/${encodeURIComponent(folder.id)}`,
        { method: "DELETE" }
      );
      setState(data);
    } catch (err) {
      setError(String(err));
    }
  };

  const handleOpenItem = (item: LibraryItem) => {
    if (!item.exists) {
      void alertAction({
        title: "文件已失效",
        description: `该文件在本地路径中已不存在或已被移动，无法打开。\n原地址：${item.file_path}`,
      });
      return;
    }
    openTab({
      id: `library-doc:${item.id}`,
      kind: "library-doc",
      title: item.display_name,
      libraryItemId: item.id,
    });
  };

  const handleOpenItemFolder = async (item: LibraryItem) => {
    setError(null);
    try {
      await apiFetch(`/api/library/items/${encodeURIComponent(item.id)}/open-folder`, {
        method: "POST",
      });
    } catch (err) {
      void alertAction({
        title: "文件已失效",
        description: String(err),
      });
      void loadLibrary();
    }
  };

  const handleSaveRename = async (itemId: string) => {
    const nextName = editingName.trim();
    if (!nextName) {
      setEditingItemId(null);
      return;
    }
    setError(null);
    try {
      const updated = await apiFetch<LibraryItem>(
        `/api/library/items/${encodeURIComponent(itemId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ display_name: nextName }),
        }
      );
      setState((prev) => ({
        ...prev,
        items: prev.items.map((it) => (it.id === itemId ? updated : it)),
      }));
      setEditingItemId(null);
    } catch (err) {
      setError(String(err));
    }
  };

  const availableExts = useMemo(() => {
    const set = new Set<string>();
    for (const it of state.items) {
      if (it.file_ext) set.add(it.file_ext.toLowerCase());
    }
    return Array.from(set).sort();
  }, [state.items]);

  const filteredItems = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return state.items.filter((it) => {
      if (extFilter !== "__all__" && it.file_ext.toLowerCase() !== extFilter) {
        return false;
      }
      if (!kw) return true;
      return (
        it.display_name.toLowerCase().includes(kw) ||
        it.original_name.toLowerCase().includes(kw)
      );
    });
  }, [state.items, search, extFilter]);

  return (
    <div className="h-full overflow-y-auto px-6 py-8">
      <div className="org-content-container space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <Library className="w-5 h-5 shrink-0" style={{ color: "var(--org-accent)" }} />
            <h1 className="text-lg font-semibold">资料库</h1>
            <span
              className="text-xs font-mono px-2 py-0.5 rounded-full"
              style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
            >
              {state.items.length}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePickNativeFolder}
              disabled={pickingFolder}
              className="px-3.5 py-1.5 rounded-lg text-sm font-medium flex items-center gap-1.5 cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-60"
              style={{
                background: "var(--org-accent)",
                color: "var(--org-accent-fg)",
              }}
            >
              {pickingFolder ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <FolderPlus className="w-4 h-4" />
              )}
              选择本地文件夹
            </button>
            <button
              type="button"
              onClick={() => setAddingFolder((v) => !v)}
              title="手动输入路径"
              className="h-8 px-2.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors hover:border-[var(--org-accent)]"
              style={{ background: "var(--org-surface)" }}
            >
              手动路径
            </button>
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              title="刷新扫描已链接文件夹"
              className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer transition-colors hover:border-[var(--org-accent)] disabled:opacity-60"
              style={{ background: "var(--org-surface)" }}
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Add Linked Folder Form */}
        {addingFolder && (
          <form
            onSubmit={handleAddFolder}
            className="rounded-xl border p-4 space-y-3"
            style={{ background: "var(--org-surface-subtle)" }}
          >
            <div className="text-xs font-semibold">添加本地链接文件夹（支持递归解包嵌套目录，如 Zotero storage）</div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <input
                type="text"
                value={folderPathInput}
                onChange={(e) => setFolderPathInput(e.target.value)}
                placeholder="本地文件夹路径，例如 ~/Zotero/storage 或 ~/Books"
                className="md:col-span-2 px-3 py-2 rounded-lg border text-xs font-mono outline-none focus:border-[var(--org-accent)]"
                style={{ background: "var(--org-surface)" }}
              />
              <input
                type="text"
                value={folderNameInput}
                onChange={(e) => setFolderNameInput(e.target.value)}
                placeholder="来源备注名（可选）"
                className="px-3 py-2 rounded-lg border text-xs outline-none focus:border-[var(--org-accent)]"
                style={{ background: "var(--org-surface)" }}
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddingFolder(false)}
                className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
                style={{ background: "var(--org-surface)" }}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingFolder || !folderPathInput.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
                style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
              >
                {savingFolder && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                确认链接并扫描
              </button>
            </div>
          </form>
        )}

        {error && (
          <div className="text-xs px-3.5 py-2.5 rounded-xl border border-red-300 text-red-600 bg-red-50/70">
            {error}
          </div>
        )}
        {notice && (
          <div
            className="text-xs px-3.5 py-2.5 rounded-xl border"
            style={{
              background: "var(--org-accent-soft)",
              borderColor: "var(--org-accent-ring)",
              color: "var(--org-accent)",
            }}
          >
            {notice}
          </div>
        )}

        {/* Linked Source Folders Strip */}
        <section className="space-y-2">
          <div className="text-xs font-semibold" style={{ color: "var(--org-muted)" }}>
            已链接文件夹 ({state.folders.length})
          </div>
          {state.folders.length === 0 ? (
            <div
              className="rounded-xl border px-4 py-3 text-xs"
              style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
            >
              无
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {state.folders.map((folder) => (
                <div
                  key={folder.id}
                  title={folder.path}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs"
                  style={{ background: "var(--org-surface)" }}
                >
                  <FolderOpen className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--org-accent)" }} />
                  <span className="font-medium">{folder.name}</span>
                  <span className="font-mono text-[11px]" style={{ color: "var(--org-muted)" }}>
                    {folder.item_count}
                  </span>
                  {!folder.exists && (
                    <span className="text-[10px] text-amber-600 font-medium">目录失效</span>
                  )}
                  <button
                    type="button"
                    onClick={() => handleUnlinkFolder(folder)}
                    title="解除链接（不删除本地文件）"
                    className="p-0.5 rounded opacity-60 hover:opacity-100 cursor-pointer"
                  >
                    <Unlink className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Search + Format Filter */}
        {state.items.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search
                className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2"
                style={{ color: "var(--org-muted)" }}
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索资料名称..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg border text-xs outline-none focus:border-[var(--org-accent)]"
                style={{ background: "var(--org-surface)" }}
              />
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setExtFilter("__all__")}
                className="px-2.5 py-1 rounded-lg border text-xs cursor-pointer"
                style={{
                  background: extFilter === "__all__" ? "var(--org-accent-soft)" : "var(--org-surface)",
                  borderColor: extFilter === "__all__" ? "var(--org-accent)" : "var(--org-border)",
                  color: extFilter === "__all__" ? "var(--org-accent)" : "var(--org-muted)",
                }}
              >
                全部 ({state.items.length})
              </button>
              {availableExts.map((ext) => (
                <button
                  key={ext}
                  type="button"
                  onClick={() => setExtFilter(ext)}
                  className="px-2.5 py-1 rounded-lg border text-xs font-mono cursor-pointer"
                  style={{
                    background: extFilter === ext ? "var(--org-accent-soft)" : "var(--org-surface)",
                    borderColor: extFilter === ext ? "var(--org-accent)" : "var(--org-border)",
                    color: extFilter === ext ? "var(--org-accent)" : "var(--org-muted)",
                  }}
                >
                  {ext.replace(/^\./, "").toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Flattened File Items (No paths displayed, no folder grouping, read-only) */}
        <section
          className="rounded-xl border overflow-hidden"
          style={{ background: "var(--org-surface)" }}
        >
          {loading ? (
            <div
              className="p-8 flex items-center justify-center gap-2 text-xs"
              style={{ color: "var(--org-muted)" }}
            >
              <Loader2 className="w-4 h-4 animate-spin" />
              正在加载资料库...
            </div>
          ) : state.items.length === 0 ? (
            <div className="p-10 text-center text-sm" style={{ color: "var(--org-muted)" }}>
              无
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="p-8 text-center text-xs" style={{ color: "var(--org-muted)" }}>
              没有匹配的资料文件
            </div>
          ) : (
            <div className="divide-y">
              {filteredItems.map((item) => {
                const isEditing = editingItemId === item.id;
                const extLabel = item.file_ext.replace(/^\./, "").toUpperCase();
                return (
                  <div
                    key={item.id}
                    onClick={() => {
                      if (!isEditing) handleOpenItem(item);
                    }}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--org-hover)] cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      {item.exists ? (
                        <FileText className="w-4 h-4 shrink-0 opacity-70" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
                      )}

                      {isEditing ? (
                        <div
                          className="flex items-center gap-1.5 flex-1 min-w-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            autoFocus
                            type="text"
                            value={editingName}
                            onChange={(e) => setEditingName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") void handleSaveRename(item.id);
                              if (e.key === "Escape") setEditingItemId(null);
                            }}
                            className="flex-1 min-w-0 px-2 py-1 rounded-md border text-xs outline-none focus:border-[var(--org-accent)]"
                            style={{ background: "var(--org-bg)" }}
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveRename(item.id)}
                            title="保存名称"
                            className="p-1 rounded-md cursor-pointer"
                            style={{ color: "var(--org-accent)" }}
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingItemId(null)}
                            title="取消"
                            className="p-1 rounded-md cursor-pointer opacity-60 hover:opacity-100"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="min-w-0 flex items-center gap-2 flex-1">
                          <span
                            className={`text-sm font-medium truncate ${
                              item.exists ? "" : "line-through opacity-60"
                            }`}
                          >
                            {item.display_name}
                          </span>
                          <span
                            className="text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0"
                            style={{
                              background: "var(--org-surface-subtle)",
                              color: "var(--org-muted)",
                            }}
                          >
                            {extLabel}
                          </span>
                          {item.size_bytes > 0 && (
                            <span
                              className="text-[11px] font-mono shrink-0"
                              style={{ color: "var(--org-muted)" }}
                            >
                              {formatFileSize(item.size_bytes)}
                            </span>
                          )}
                          {!item.exists && (
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded font-medium shrink-0"
                              style={{
                                background: "rgba(217, 119, 6, 0.12)",
                                color: "#B45309",
                              }}
                            >
                              文件失效
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {!isEditing && (
                      <div
                        className="flex items-center gap-1.5 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => handleOpenItem(item)}
                          title="读取并阅读此文件"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)]"
                          style={{
                            background: item.exists
                              ? "var(--org-accent-soft)"
                              : "var(--org-surface-subtle)",
                            borderColor: item.exists
                              ? "var(--org-accent-ring)"
                              : "var(--org-border)",
                            color: item.exists ? "var(--org-accent)" : "var(--org-muted)",
                          }}
                        >
                          <BookOpen className="w-3.5 h-3.5" />
                          阅读
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingItemId(item.id);
                            setEditingName(item.display_name);
                          }}
                          title="在 Organon 中为此文件起名（不改原文件名）"
                          className="p-1.5 rounded-lg cursor-pointer opacity-65 hover:opacity-100"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleOpenItemFolder(item)}
                          title="打开文件所在目录"
                          className="p-1.5 rounded-lg cursor-pointer opacity-65 hover:opacity-100"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
