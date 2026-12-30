import { useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  Columns2,
  Database,
  FileCode2,
  FileText,
  Lightbulb,
  ListChecks,
  PanelRightOpen,
  Rows2,
  Settings,
  Sparkles,
  X,
} from "lucide-react";
import { SettingsView } from "@/components/settings/SettingsView";
import { HtmlViewerTab } from "@/components/tabs/HtmlViewerTab";
import {
  useWorkspaceStore,
  type DropZone,
  type LeafPaneNode,
  type TabKind,
  type WorkbenchTab,
} from "@/stores/workspaceStore";

const TAB_DRAG_MIME = "application/x-organon-tab";

const DROP_ZONE_LABELS: Record<DropZone, string> = {
  left: "向左分栏",
  right: "向右分栏",
  top: "向上分栏",
  bottom: "向下分栏",
  center: "移动到此分栏",
};

function TabIcon({ kind }: { kind: TabKind }) {
  const cls = "w-4 h-4 shrink-0";
  switch (kind) {
    case "kb":
      return <Database className={cls} />;
    case "course-outline":
      return <BookOpen className={cls} />;
    case "chapter":
      return <FileText className={cls} />;
    case "html-viewer":
      return <FileCode2 className={cls} />;
    case "settings":
      return <Settings className={cls} />;
    case "problems":
      return <ListChecks className={cls} />;
    case "question-idea":
      return <Lightbulb className={cls} />;
    case "question-answer":
      return <CheckCircle2 className={cls} />;
    case "question-interactive":
      return <FileCode2 className={cls} />;
    default:
      return <Sparkles className={cls} />;
  }
}

interface TabPaneProps {
  node: LeafPaneNode;
  canClosePane: boolean;
  isTopRight: boolean;
  renderTabContent: (tab: WorkbenchTab) => React.ReactNode;
}

export function TabPane({
  node,
  canClosePane,
  isTopRight,
  renderTabContent,
}: TabPaneProps) {
  const focusedPaneId = useWorkspaceStore((s) => s.focusedPaneId);
  const draggingTab = useWorkspaceStore((s) => s.draggingTab);
  const rightCollapsed = useWorkspaceStore((s) => s.rightCollapsed);
  const terminalBusy = useWorkspaceStore((s) => s.terminalBusy);
  const setActiveTab = useWorkspaceStore((s) => s.setActiveTab);
  const closeTab = useWorkspaceStore((s) => s.closeTab);
  const focusPane = useWorkspaceStore((s) => s.focusPane);
  const splitPane = useWorkspaceStore((s) => s.splitPane);
  const closePane = useWorkspaceStore((s) => s.closePane);
  const moveTab = useWorkspaceStore((s) => s.moveTab);
  const setDraggingTab = useWorkspaceStore((s) => s.setDraggingTab);
  const toggleRight = useWorkspaceStore((s) => s.toggleRight);

  const [barInsertIndex, setBarInsertIndex] = useState<number | null>(null);
  const [bodyDropZone, setBodyDropZone] = useState<DropZone | null>(null);

  const tabs = node.tabs;
  const activeTab = tabs.find((t) => t.id === node.activeTabId) ?? tabs[0] ?? null;
  const isFocused = focusedPaneId === node.id;

  const resolveDraggedPayload = (
    e: React.DragEvent
  ): { tabId: string; sourcePaneId: string } | null => {
    if (draggingTab) return draggingTab;
    try {
      const raw = e.dataTransfer.getData(TAB_DRAG_MIME);
      if (raw) {
        const parsed = JSON.parse(raw) as { tabId?: string; sourcePaneId?: string };
        if (parsed.tabId && parsed.sourcePaneId) {
          return { tabId: parsed.tabId, sourcePaneId: parsed.sourcePaneId };
        }
      }
    } catch {
      // Ignore non-tab drag payloads
    }
    return null;
  };

  const handleTabDragStart = (e: React.DragEvent, tabId: string) => {
    const payload = { tabId, sourcePaneId: node.id };
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData(TAB_DRAG_MIME, JSON.stringify(payload));
      e.dataTransfer.setData("text/plain", tabId);
    } catch {
      // Some browsers restrict setData in certain modes
    }
    setDraggingTab(payload);
  };

  const handleTabDragEnd = () => {
    setDraggingTab(null);
    setBarInsertIndex(null);
    setBodyDropZone(null);
  };

  // ---------- Tab Strip Drag-Over / Drop ----------
  const handleTabItemDragOver = (e: React.DragEvent, idx: number) => {
    if (!draggingTab) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    const rect = e.currentTarget.getBoundingClientRect();
    const isAfter = e.clientX > rect.left + rect.width / 2;
    setBarInsertIndex(isAfter ? idx + 1 : idx);
    setBodyDropZone(null);
  };

  const handleTabStripDragOver = (e: React.DragEvent) => {
    if (!draggingTab) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setBarInsertIndex(tabs.length);
    setBodyDropZone(null);
  };

  const handleTabStripDrop = (e: React.DragEvent, explicitIndex?: number) => {
    const payload = resolveDraggedPayload(e);
    if (!payload) return;
    e.preventDefault();
    e.stopPropagation();
    const targetIdx = explicitIndex ?? barInsertIndex ?? tabs.length;
    moveTab(payload.sourcePaneId, payload.tabId, node.id, "center", targetIdx);
    setBarInsertIndex(null);
    setBodyDropZone(null);
    setDraggingTab(null);
  };

  // ---------- Pane Body 5-Zone Drag-Over / Drop ----------
  const computeBodyDropZone = (e: React.DragEvent): DropZone | null => {
    if (!draggingTab) return null;
    const isSelf = draggingTab.sourcePaneId === node.id;
    if (isSelf && tabs.length <= 1) {
      return null;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const rx = (e.clientX - rect.left) / rect.width;
    const ry = (e.clientY - rect.top) / rect.height;

    const edge = 0.27;
    if (rx >= edge && rx <= 1 - edge && ry >= edge && ry <= 1 - edge) {
      // Dropping onto center of the same pane is a no-op
      return isSelf ? null : "center";
    }

    const distLeft = rx;
    const distRight = 1 - rx;
    const distTop = ry;
    const distBottom = 1 - ry;
    const minDist = Math.min(distLeft, distRight, distTop, distBottom);

    if (minDist === distLeft) return "left";
    if (minDist === distRight) return "right";
    if (minDist === distTop) return "top";
    return "bottom";
  };

  const handleBodyDragOver = (e: React.DragEvent) => {
    if (!draggingTab) return;
    const zone = computeBodyDropZone(e);
    if (!zone) {
      setBodyDropZone(null);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    setBodyDropZone(zone);
    setBarInsertIndex(null);
  };

  const handleBodyDrop = (e: React.DragEvent) => {
    const payload = resolveDraggedPayload(e);
    if (!payload) return;
    const zone = bodyDropZone ?? computeBodyDropZone(e);
    if (!zone) return;
    e.preventDefault();
    e.stopPropagation();
    moveTab(payload.sourcePaneId, payload.tabId, node.id, zone);
    setBodyDropZone(null);
    setBarInsertIndex(null);
    setDraggingTab(null);
  };

  const previewOverlayStyle = (zone: DropZone): React.CSSProperties => {
    const base: React.CSSProperties = {
      position: "absolute",
      pointerEvents: "none",
      borderRadius: 10,
      border: "2px solid var(--org-accent)",
      background: "color-mix(in srgb, var(--org-accent) 14%, transparent)",
      transition: "all 110ms ease",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
    };
    switch (zone) {
      case "left":
        return { ...base, top: 8, bottom: 8, left: 8, width: "calc(50% - 12px)" };
      case "right":
        return { ...base, top: 8, bottom: 8, right: 8, width: "calc(50% - 12px)" };
      case "top":
        return { ...base, left: 8, right: 8, top: 8, height: "calc(50% - 12px)" };
      case "bottom":
        return { ...base, left: 8, right: 8, bottom: 8, height: "calc(50% - 12px)" };
      default:
        return { ...base, inset: 8 };
    }
  };

  return (
    <div
      onMouseDown={() => focusPane(node.id)}
      className="flex-1 w-full h-full flex flex-col min-w-0 min-h-0"
      style={{ background: "var(--org-surface)" }}
    >
      {/* IDE-style Draggable Tab Strip */}
      <div
        onDragOver={handleTabStripDragOver}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setBarInsertIndex(null);
          }
        }}
        onDrop={(e) => handleTabStripDrop(e)}
        className="h-11 flex items-center justify-between border-b px-2 gap-1.5 shrink-0 select-none transition-colors"
        style={{
          background:
            barInsertIndex !== null ? "var(--org-accent-soft)" : "var(--org-bg)",
        }}
      >
        <div className="flex items-center gap-0.5 overflow-x-auto min-w-0 flex-1 h-full py-1">
          {tabs.map((tab, idx) => {
            const active = tab.id === activeTab?.id;
            const isBeingDragged =
              draggingTab?.tabId === tab.id && draggingTab?.sourcePaneId === node.id;
            const showLeftIndicator = barInsertIndex === idx;
            const showRightIndicator =
              idx === tabs.length - 1 && barInsertIndex === tabs.length;

            return (
              <div
                key={tab.id}
                draggable
                onDragStart={(e) => handleTabDragStart(e, tab.id)}
                onDragEnd={handleTabDragEnd}
                onDragOver={(e) => handleTabItemDragOver(e, idx)}
                onDrop={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const isAfter = e.clientX > rect.left + rect.width / 2;
                  handleTabStripDrop(e, isAfter ? idx + 1 : idx);
                }}
                onClick={() => setActiveTab(tab.id, node.id)}
                title={`${tab.title}（可拖动到其他分栏或边缘自由分屏）`}
                className="relative group flex items-center gap-2 px-3 h-8 rounded-lg text-sm font-medium cursor-grab active:cursor-grabbing transition-colors shrink-0 max-w-[210px]"
                style={{
                  background: active ? "var(--org-surface)" : "transparent",
                  color: active ? "var(--org-fg)" : "var(--org-muted)",
                  opacity: isBeingDragged ? 0.45 : 1,
                  boxShadow:
                    active && isFocused
                      ? "inset 0 -2px 0 var(--org-accent), 0 1px 2px rgba(0,0,0,0.05)"
                      : active
                      ? "0 1px 2px rgba(0,0,0,0.05)"
                      : "none",
                }}
              >
                {showLeftIndicator && (
                  <span
                    className="absolute left-0 top-1 bottom-1 w-0.5 rounded-full pointer-events-none"
                    style={{ background: "var(--org-accent)" }}
                  />
                )}
                <TabIcon kind={tab.kind} />
                <span className="truncate">{tab.title}</span>
                <button
                  type="button"
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id, node.id);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/10 cursor-pointer"
                  title="关闭标签页"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
                {showRightIndicator && (
                  <span
                    className="absolute right-0 top-1 bottom-1 w-0.5 rounded-full pointer-events-none"
                    style={{ background: "var(--org-accent)" }}
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Pane Split, Close, and Top-Right Expand Right Dock Button */}
        <div className="flex items-center gap-0.5 shrink-0">
          {activeTab && (
            <>
              <button
                type="button"
                onClick={() => splitPane(node.id, "horizontal", activeTab.id)}
                title="向右分栏"
                className="org-icon-btn w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer"
              >
                <Columns2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => splitPane(node.id, "vertical", activeTab.id)}
                title="向下分栏"
                className="org-icon-btn w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer"
              >
                <Rows2 className="w-4 h-4" />
              </button>
            </>
          )}
          {canClosePane && (
            <button
              type="button"
              onClick={() => closePane(node.id)}
              title="关闭此分栏"
              className="org-icon-btn w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
          {isTopRight && rightCollapsed && (
            <>
              <span
                className="w-px h-4 mx-1 shrink-0"
                style={{ background: "var(--org-border)" }}
              />
              <button
                type="button"
                onClick={toggleRight}
                title={
                  terminalBusy
                    ? "展开右侧栏（终端进程正在后台运行）"
                    : "展开右侧栏"
                }
                className="org-icon-btn relative w-8 h-8 rounded-lg border border-transparent hover:border-[var(--org-border)] flex items-center justify-center cursor-pointer"
              >
                <PanelRightOpen className="w-[17px] h-[17px]" />
                {terminalBusy && (
                  <span
                    className="absolute top-1 right-1 w-2 h-2 rounded-full animate-pulse"
                    style={{ backgroundColor: "#D97706" }}
                  />
                )}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Tab Body + Full-Area VSCode Drop-Zone Overlay while Dragging */}
      <div className="relative flex-1 min-h-0 overflow-hidden">
        {activeTab ? (
          activeTab.kind === "settings" ? (
            <SettingsView />
          ) : activeTab.kind === "html-viewer" &&
            activeTab.courseId &&
            activeTab.htmlFilename ? (
            <HtmlViewerTab
              courseId={activeTab.courseId}
              chapterId={activeTab.chapterId}
              filename={activeTab.htmlFilename}
            />
          ) : (
            renderTabContent(activeTab)
          )
        ) : (
          <div
            className="h-full flex items-center justify-center text-xs"
            style={{ color: "var(--org-muted)" }}
          >
            没有打开的标签页
          </div>
        )}

        {draggingTab && (
          <div
            onDragOver={handleBodyDragOver}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setBodyDropZone(null);
              }
            }}
            onDrop={handleBodyDrop}
            className="absolute inset-0 z-40"
          >
            {bodyDropZone && (
              <div style={previewOverlayStyle(bodyDropZone)}>
                <span
                  className="px-3 py-1.5 rounded-full text-xs font-semibold shadow-sm"
                  style={{
                    background: "var(--org-accent)",
                    color: "var(--org-accent-fg)",
                  }}
                >
                  {DROP_ZONE_LABELS[bodyDropZone]}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
