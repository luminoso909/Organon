import { create } from "zustand";
import { apiFetch } from "@/api/client";
import { alertAction, showTerminalBusyAlert } from "@/stores/confirmStore";
import type { ChatReference } from "@/types/api";

export type TabKind =
  | "welcome"
  | "courses"
  | "library"
  | "library-doc"
  | "kb"
  | "kb-doc"
  | "notes"
  | "private"
  | "course-outline"
  | "chapter"
  | "html-viewer"
  | "settings"
  | "problems"
  | "question-idea"
  | "question-answer"
  | "question-interactive";

export interface WorkbenchTab {
  id: string;
  kind: TabKind;
  title: string;
  courseId?: string;
  chapterId?: string;
  htmlFilename?: string;
  docId?: string;
  libraryItemId?: string;
}

export type SplitDirection = "horizontal" | "vertical";
export type DropZone = "center" | "left" | "right" | "top" | "bottom";
export type SettingsSection = "general" | "appearance" | "rag" | "models" | "terminal" | "about";

export type RightDockPanelId =
  | "chat"
  | "terminal"
  | "annotations"
  | "question-idea"
  | "question-answer"
  | "question-interactive";
export type RightDockSlot = "top" | "bottom";

export type QuestionPanelPlacement =
  | "inline"
  | "side-top"
  | "side-bottom"
  | "side-tab"
  | "right-dock-top"
  | "right-dock-bottom"
  | "tab";

export interface LeafPaneNode {
  type: "leaf";
  id: string;
  tabs: WorkbenchTab[];
  activeTabId: string | null;
}

export interface SplitPaneNode {
  type: "split";
  id: string;
  direction: SplitDirection;
  ratio: number; // 0.15 - 0.85 (first child share)
  first: LayoutNode;
  second: LayoutNode;
}

export type LayoutNode = LeafPaneNode | SplitPaneNode;

export interface DraggingTabState {
  tabId: string;
  sourcePaneId: string;
}

const WELCOME_TAB: WorkbenchTab = {
  id: "welcome",
  kind: "welcome",
  title: "总览",
};

const SETTINGS_SECTION_STORAGE_KEY = "organon.settings.lastSection";
const QUESTION_LAYOUT_STORAGE_KEY = "organon.problems.subpanelLayout";
const WORKSPACE_LAYOUT_STORAGE_KEY = "organon.workspace.layout.v1";
const VALID_SETTINGS_SECTIONS: SettingsSection[] = [
  "general",
  "appearance",
  "rag",
  "models",
  "terminal",
  "about",
];
const VALID_PLACEMENTS: QuestionPanelPlacement[] = [
  "inline",
  "side-top",
  "side-bottom",
  "side-tab",
  "right-dock-top",
  "right-dock-bottom",
  "tab",
];
const VALID_TAB_KINDS: TabKind[] = [
  "welcome",
  "courses",
  "library",
  "library-doc",
  "kb",
  "kb-doc",
  "notes",
  "private",
  "course-outline",
  "chapter",
  "html-viewer",
  "settings",
  "problems",
  "question-idea",
  "question-answer",
  "question-interactive",
];
const VALID_DOCK_PANELS: RightDockPanelId[] = [
  "chat",
  "terminal",
  "annotations",
  "question-idea",
  "question-answer",
  "question-interactive",
];

function validateTab(raw: unknown): WorkbenchTab | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id.trim()) return null;
  if (typeof obj.kind !== "string" || !VALID_TAB_KINDS.includes(obj.kind as TabKind)) return null;
  if (typeof obj.title !== "string") return null;
  const tab: WorkbenchTab = {
    id: obj.id,
    kind: obj.kind as TabKind,
    title: obj.title,
  };
  if (typeof obj.courseId === "string") tab.courseId = obj.courseId;
  if (typeof obj.chapterId === "string") tab.chapterId = obj.chapterId;
  if (typeof obj.htmlFilename === "string") tab.htmlFilename = obj.htmlFilename;
  if (typeof obj.docId === "string") tab.docId = obj.docId;
  if (typeof obj.libraryItemId === "string") tab.libraryItemId = obj.libraryItemId;
  return tab;
}

function validateLayoutNode(raw: unknown, allowEmptyLeaf = true): LayoutNode | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.type === "leaf") {
    if (typeof obj.id !== "string" || !obj.id.trim() || !Array.isArray(obj.tabs)) return null;
    const tabs = obj.tabs.map(validateTab).filter((t): t is WorkbenchTab => t !== null);
    if (tabs.length === 0) {
      if (!allowEmptyLeaf) return null;
      return {
        type: "leaf",
        id: obj.id,
        tabs: [],
        activeTabId: null,
      };
    }
    const activeTabId =
      typeof obj.activeTabId === "string" && tabs.some((t) => t.id === obj.activeTabId)
        ? obj.activeTabId
        : tabs[0].id;
    return {
      type: "leaf",
      id: obj.id,
      tabs,
      activeTabId,
    };
  }
  if (obj.type === "split") {
    if (
      typeof obj.id !== "string" ||
      !obj.id.trim() ||
      (obj.direction !== "horizontal" && obj.direction !== "vertical")
    ) {
      return null;
    }
    const first = validateLayoutNode(obj.first, false);
    const second = validateLayoutNode(obj.second, false);
    if (!first && !second) return null;
    if (!first) return second;
    if (!second) return first;
    const ratio =
      typeof obj.ratio === "number" && Number.isFinite(obj.ratio)
        ? Math.max(0.15, Math.min(0.85, obj.ratio))
        : 0.5;
    return {
      type: "split",
      id: obj.id,
      direction: obj.direction,
      ratio,
      first,
      second,
    };
  }
  return null;
}

interface PersistedWorkspaceLayout {
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  rightSplitRatio: number;
  rightDockTop: RightDockPanelId[];
  rightDockTopActive: RightDockPanelId;
  rightDockBottom: RightDockPanelId[];
  rightDockBottomActive: RightDockPanelId | null;
  layoutRoot: LayoutNode;
  focusedPaneId: string;
}

function loadInitialWorkspaceLayout(
  qPlacements: {
    idea: QuestionPanelPlacement;
    answer: QuestionPanelPlacement;
    interactive: QuestionPanelPlacement;
  }
): PersistedWorkspaceLayout {
  const defaultTop: RightDockPanelId[] = ["chat", "terminal", "annotations"];
  const defaultBottom: RightDockPanelId[] = [];
  if (qPlacements.idea === "right-dock-top") defaultTop.push("question-idea");
  if (qPlacements.idea === "right-dock-bottom") defaultBottom.push("question-idea");
  if (qPlacements.answer === "right-dock-top") defaultTop.push("question-answer");
  if (qPlacements.answer === "right-dock-bottom") defaultBottom.push("question-answer");
  if (qPlacements.interactive === "right-dock-top") defaultTop.push("question-interactive");
  if (qPlacements.interactive === "right-dock-bottom") defaultBottom.push("question-interactive");
  const defaultRoot = createDefaultRoot();

  const fallback: PersistedWorkspaceLayout = {
    leftWidth: 256,
    rightWidth: 390,
    leftCollapsed: false,
    rightCollapsed: false,
    rightSplitRatio: 0.56,
    rightDockTop: defaultTop,
    rightDockTopActive: "chat",
    rightDockBottom: defaultBottom,
    rightDockBottomActive: defaultBottom[0] ?? null,
    layoutRoot: defaultRoot,
    focusedPaneId: defaultRoot.id,
  };

  try {
    const raw = window.localStorage.getItem(WORKSPACE_LAYOUT_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return fallback;

    const hydratedRoot = validateLayoutNode(parsed.layoutRoot) ?? defaultRoot;
    const focusedPaneId =
      typeof parsed.focusedPaneId === "string" && findLeaf(hydratedRoot, parsed.focusedPaneId)
        ? parsed.focusedPaneId
        : findFirstLeaf(hydratedRoot).id;

    const filterDock = (arr: unknown): RightDockPanelId[] =>
      Array.isArray(arr)
        ? arr.filter(
            (x): x is RightDockPanelId =>
              typeof x === "string" && VALID_DOCK_PANELS.includes(x as RightDockPanelId)
          )
        : [];

    let top = filterDock(parsed.rightDockTop);
    let bottom = filterDock(parsed.rightDockBottom).filter((id) => !top.includes(id));

    // Ensure core panels always exist somewhere in the dock
    if (!top.includes("chat") && !bottom.includes("chat")) top = ["chat", ...top];
    if (!top.includes("terminal") && !bottom.includes("terminal")) top = [...top, "terminal"];
    if (!top.includes("annotations") && !bottom.includes("annotations")) {
      top = [...top, "annotations"];
    }

    const rawTopAct = parsed.rightDockTopActive as RightDockPanelId;
    const rawBotAct = parsed.rightDockBottomActive as RightDockPanelId | null;
    const normDock = normalizeRightDock(
      top,
      VALID_DOCK_PANELS.includes(rawTopAct) ? rawTopAct : top[0] ?? "chat",
      bottom,
      rawBotAct && VALID_DOCK_PANELS.includes(rawBotAct) ? rawBotAct : null
    );

    return {
      leftWidth:
        typeof parsed.leftWidth === "number" && Number.isFinite(parsed.leftWidth)
          ? Math.max(200, Math.min(420, Math.round(parsed.leftWidth)))
          : fallback.leftWidth,
      rightWidth:
        typeof parsed.rightWidth === "number" && Number.isFinite(parsed.rightWidth)
          ? Math.max(260, Math.min(720, Math.round(parsed.rightWidth)))
          : fallback.rightWidth,
      leftCollapsed: Boolean(parsed.leftCollapsed),
      rightCollapsed: Boolean(parsed.rightCollapsed),
      rightSplitRatio:
        typeof parsed.rightSplitRatio === "number" && Number.isFinite(parsed.rightSplitRatio)
          ? Math.max(0.2, Math.min(0.8, parsed.rightSplitRatio))
          : fallback.rightSplitRatio,
      ...normDock,
      layoutRoot: hydratedRoot,
      focusedPaneId,
    };
  } catch {
    return fallback;
  }
}

function loadInitialSettingsSection(): SettingsSection {
  try {
    const raw = window.localStorage.getItem(SETTINGS_SECTION_STORAGE_KEY);
    if (raw && VALID_SETTINGS_SECTIONS.includes(raw as SettingsSection)) {
      return raw as SettingsSection;
    }
  } catch {
    // Ignore storage access errors
  }
  return "general";
}

function loadInitialQuestionPlacements(): {
  idea: QuestionPanelPlacement;
  answer: QuestionPanelPlacement;
  interactive: QuestionPanelPlacement;
} {
  try {
    const raw = window.localStorage.getItem(QUESTION_LAYOUT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as {
        idea?: string;
        answer?: string;
        interactive?: string;
      };
      const idea = VALID_PLACEMENTS.includes(parsed.idea as QuestionPanelPlacement)
        ? (parsed.idea as QuestionPanelPlacement)
        : "inline";
      const answer = VALID_PLACEMENTS.includes(parsed.answer as QuestionPanelPlacement)
        ? (parsed.answer as QuestionPanelPlacement)
        : "inline";
      const interactive = VALID_PLACEMENTS.includes(parsed.interactive as QuestionPanelPlacement)
        ? (parsed.interactive as QuestionPanelPlacement)
        : "inline";
      return { idea, answer, interactive };
    }
  } catch {
    // Ignore
  }
  return { idea: "inline", answer: "inline", interactive: "inline" };
}

function saveQuestionPlacements(
  idea: QuestionPanelPlacement,
  answer: QuestionPanelPlacement,
  interactive: QuestionPanelPlacement
) {
  try {
    window.localStorage.setItem(
      QUESTION_LAYOUT_STORAGE_KEY,
      JSON.stringify({ idea, answer, interactive })
    );
  } catch {
    // Ignore
  }
}

let nodeSeq = 1;
function makeNodeId(prefix: "pane" | "split"): string {
  nodeSeq += 1;
  return `${prefix}-${nodeSeq}-${Math.random().toString(36).slice(2, 6)}`;
}

// ---------- Pure Recursive Layout Tree Helpers ----------

export function findLeaf(node: LayoutNode, paneId: string): LeafPaneNode | null {
  if (node.type === "leaf") {
    return node.id === paneId ? node : null;
  }
  return findLeaf(node.first, paneId) ?? findLeaf(node.second, paneId);
}

export function findFirstLeaf(node: LayoutNode): LeafPaneNode {
  if (node.type === "leaf") return node;
  return findFirstLeaf(node.first);
}

export function findLeafWithTab(node: LayoutNode, tabId: string): LeafPaneNode | null {
  if (node.type === "leaf") {
    return node.tabs.some((t) => t.id === tabId) ? node : null;
  }
  return findLeafWithTab(node.first, tabId) ?? findLeafWithTab(node.second, tabId);
}

export function countLeaves(node: LayoutNode): number {
  if (node.type === "leaf") return 1;
  return countLeaves(node.first) + countLeaves(node.second);
}

function mapLeaves(node: LayoutNode, fn: (leaf: LeafPaneNode) => LeafPaneNode): LayoutNode {
  if (node.type === "leaf") return fn(node);
  const first = mapLeaves(node.first, fn);
  const second = mapLeaves(node.second, fn);
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

function updateLeaf(
  node: LayoutNode,
  paneId: string,
  fn: (leaf: LeafPaneNode) => LeafPaneNode
): LayoutNode {
  if (node.type === "leaf") {
    return node.id === paneId ? fn(node) : node;
  }
  const first = updateLeaf(node.first, paneId, fn);
  const second = updateLeaf(node.second, paneId, fn);
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

function replaceLeaf(node: LayoutNode, paneId: string, replacement: LayoutNode): LayoutNode {
  if (node.type === "leaf") {
    return node.id === paneId ? replacement : node;
  }
  const first = replaceLeaf(node.first, paneId, replacement);
  const second = replaceLeaf(node.second, paneId, replacement);
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

function updateSplitRatioNode(node: LayoutNode, splitId: string, ratio: number): LayoutNode {
  if (node.type === "leaf") return node;
  if (node.id === splitId) {
    return { ...node, ratio: Math.max(0.15, Math.min(0.85, ratio)) };
  }
  const first = updateSplitRatioNode(node.first, splitId, ratio);
  const second = updateSplitRatioNode(node.second, splitId, ratio);
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

function pruneEmptyLeaves(node: LayoutNode): LayoutNode | null {
  if (node.type === "leaf") {
    return node.tabs.length > 0 ? node : null;
  }
  const first = pruneEmptyLeaves(node.first);
  const second = pruneEmptyLeaves(node.second);
  if (!first && !second) return null;
  if (!first) return second;
  if (!second) return first;
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

function resolveFocusState(root: LayoutNode, preferredPaneId: string) {
  const leaf = findLeaf(root, preferredPaneId) ?? findFirstLeaf(root);
  const activeTabId = leaf.activeTabId ?? leaf.tabs[0]?.id ?? null;
  return {
    layoutRoot: root,
    focusedPaneId: leaf.id,
    activePrimaryTabId: activeTabId,
  };
}

function createEmptyRoot(): LeafPaneNode {
  return {
    type: "leaf",
    id: "pane-root",
    tabs: [],
    activeTabId: null,
  };
}

function createDefaultRoot(): LeafPaneNode {
  return {
    type: "leaf",
    id: "pane-root",
    tabs: [WELCOME_TAB],
    activeTabId: WELCOME_TAB.id,
  };
}

function normalizeRightDock(
  top: RightDockPanelId[],
  topActive: RightDockPanelId,
  bottom: RightDockPanelId[],
  bottomActive: RightDockPanelId | null
) {
  let nextTop = [...top];
  let nextBottom = [...bottom];
  let nextTopActive = topActive;
  let nextBottomActive = bottomActive;

  // If top is empty, promote bottom to top
  if (nextTop.length === 0 && nextBottom.length > 0) {
    nextTop = nextBottom;
    nextBottom = [];
    nextTopActive =
      nextBottomActive && nextTop.includes(nextBottomActive) ? nextBottomActive : nextTop[0];
    nextBottomActive = null;
  }
  if (nextTop.length === 0) {
    nextTop = ["chat"];
    nextBottom = ["terminal"];
    nextTopActive = "chat";
    nextBottomActive = "terminal";
  }
  if (!nextTop.includes(nextTopActive)) {
    nextTopActive = nextTop[0];
  }
  if (nextBottom.length === 0) {
    nextBottomActive = null;
  } else if (!nextBottomActive || !nextBottom.includes(nextBottomActive)) {
    nextBottomActive = nextBottom[0];
  }

  return {
    rightDockTop: nextTop,
    rightDockTopActive: nextTopActive,
    rightDockBottom: nextBottom,
    rightDockBottomActive: nextBottomActive,
  };
}

// ---------- Store Interface ----------

interface WorkspaceState {
  leftWidth: number;
  rightWidth: number;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  rightSplitRatio: number; // 0.2 - 0.8 (top dock slot fraction)

  // Right Dock composable layout (Chat / Terminal / optional Question Idea & Answer)
  rightDockTop: RightDockPanelId[];
  rightDockTopActive: RightDockPanelId;
  rightDockBottom: RightDockPanelId[];
  rightDockBottomActive: RightDockPanelId | null;
  draggingDockPanel: RightDockPanelId | null;

  // Question sub-panel free placement (ProblemsView <-> Right Dock <-> Main Tab)
  questionIdeaPlacement: QuestionPanelPlacement;
  questionAnswerPlacement: QuestionPanelPlacement;
  questionInteractivePlacement: QuestionPanelPlacement;

  // Live single-terminal PTY runtime status
  terminalConnected: boolean;
  terminalBusy: boolean;
  terminalProcess: string;

  // Recursive VSCode-style split layout tree
  layoutRoot: LayoutNode;
  focusedPaneId: string;
  activePrimaryTabId: string | null;
  draggingTab: DraggingTabState | null;

  // Settings navigation memory & floating modal window
  activeSettingsSection: SettingsSection;
  settingsModalOpen: boolean;
  settingsScrollTopBySection: Record<SettingsSection, number>;

  // Cross-panel interaction signals
  highlightedBlock: {
    chapterId: string;
    blockId: string;
    quoteText?: string;
    quoteOffset?: number;
    nonce: number;
  } | null;
  pendingChatRefs: ChatReference[];
  terminalWriter: ((text: string) => boolean) | null;

  setLeftWidth: (w: number) => void;
  setRightWidth: (w: number) => void;
  toggleLeft: () => void;
  toggleRight: () => void;
  setRightCollapsed: (collapsed: boolean) => void;
  setRightSplitRatio: (ratio: number) => void;

  setRightDockActive: (slot: RightDockSlot, panelId: RightDockPanelId) => void;
  moveRightDockPanel: (
    panelId: RightDockPanelId,
    targetSlot: RightDockSlot,
    insertIndex?: number
  ) => void;
  removeRightDockPanel: (panelId: RightDockPanelId) => void;
  setDraggingDockPanel: (panelId: RightDockPanelId | null) => void;
  revealRightDockPanel: (panelId: RightDockPanelId) => void;

  setQuestionPanelPlacement: (
    panel: "idea" | "answer" | "interactive",
    placement: QuestionPanelPlacement
  ) => void;

  setTerminalStatus: (status: {
    connected?: boolean;
    busy: boolean;
    process: string;
  }) => void;

  openTab: (tab: WorkbenchTab, targetPaneId?: string) => void;
  closeTab: (tabId: string, paneId: string) => void;
  closeAllTabs: (paneId?: string) => void;
  cycleTab: (direction: 1 | -1) => void;
  setActiveTab: (tabId: string, paneId: string) => void;
  focusPane: (paneId: string) => void;
  splitPane: (paneId: string, direction: SplitDirection, tabId?: string) => void;
  closePane: (paneId: string) => void;
  setSplitRatio: (splitId: string, ratio: number) => void;
  moveTab: (
    sourcePaneId: string,
    tabId: string,
    targetPaneId: string,
    zone: DropZone,
    insertIndex?: number
  ) => void;
  setDraggingTab: (drag: DraggingTabState | null) => void;
  updateTabTitle: (tabId: string, title: string) => void;

  setActiveSettingsSection: (section: SettingsSection) => void;
  openSettingsModal: (section?: SettingsSection) => void;
  closeSettingsModal: () => void;
  setSettingsScrollTop: (section: SettingsSection, scrollTop: number) => void;

  focusBlock: (
    chapterId: string,
    blockId: string,
    chapterTitle?: string,
    courseId?: string,
    quoteText?: string,
    quoteOffset?: number
  ) => void;
  addChatReference: (ref: ChatReference) => void;
  removeChatReference: (refId: string) => void;
  clearChatReferences: () => void;
  registerTerminalWriter: (fn: ((text: string) => boolean) | null) => void;
  sendToTerminal: (text: string) => void;
}

const initialQPlacements = loadInitialQuestionPlacements();
const initialLayout = loadInitialWorkspaceLayout(initialQPlacements);
const initialFocus = resolveFocusState(initialLayout.layoutRoot, initialLayout.focusedPaneId);

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  leftWidth: initialLayout.leftWidth,
  rightWidth: initialLayout.rightWidth,
  leftCollapsed: initialLayout.leftCollapsed,
  rightCollapsed: initialLayout.rightCollapsed,
  rightSplitRatio: initialLayout.rightSplitRatio,

  rightDockTop: initialLayout.rightDockTop,
  rightDockTopActive: initialLayout.rightDockTopActive,
  rightDockBottom: initialLayout.rightDockBottom,
  rightDockBottomActive: initialLayout.rightDockBottomActive,
  draggingDockPanel: null,

  questionIdeaPlacement: initialQPlacements.idea,
  questionAnswerPlacement: initialQPlacements.answer,
  questionInteractivePlacement: initialQPlacements.interactive,

  terminalConnected: false,
  terminalBusy: false,
  terminalProcess: "",

  layoutRoot: initialFocus.layoutRoot,
  focusedPaneId: initialFocus.focusedPaneId,
  activePrimaryTabId: initialFocus.activePrimaryTabId,
  draggingTab: null,

  activeSettingsSection: loadInitialSettingsSection(),
  settingsModalOpen: false,
  settingsScrollTopBySection: {
    general: 0,
    appearance: 0,
    rag: 0,
    models: 0,
    terminal: 0,
    about: 0,
  },

  highlightedBlock: null,
  pendingChatRefs: [],
  terminalWriter: null,

  setLeftWidth: (w) => set({ leftWidth: Math.max(200, Math.min(420, w)) }),
  setRightWidth: (w) => set({ rightWidth: Math.max(260, Math.min(720, w)) }),
  toggleLeft: () => set((s) => ({ leftCollapsed: !s.leftCollapsed })),
  toggleRight: () => set((s) => ({ rightCollapsed: !s.rightCollapsed })),
  setRightCollapsed: (collapsed) => set({ rightCollapsed: collapsed }),
  setRightSplitRatio: (ratio) => set({ rightSplitRatio: Math.max(0.2, Math.min(0.8, ratio)) }),

  setRightDockActive: (slot, panelId) =>
    set((s) => {
      if (slot === "top" && s.rightDockTop.includes(panelId)) {
        return { rightDockTopActive: panelId };
      }
      if (slot === "bottom" && s.rightDockBottom.includes(panelId)) {
        return { rightDockBottomActive: panelId };
      }
      return s;
    }),

  moveRightDockPanel: (panelId, targetSlot, insertIndex) =>
    set((s) => {
      const top = s.rightDockTop.filter((id) => id !== panelId);
      const bottom = s.rightDockBottom.filter((id) => id !== panelId);

      if (targetSlot === "top") {
        const pos =
          insertIndex === undefined
            ? top.length
            : Math.max(0, Math.min(insertIndex, top.length));
        top.splice(pos, 0, panelId);
      } else {
        const pos =
          insertIndex === undefined
            ? bottom.length
            : Math.max(0, Math.min(insertIndex, bottom.length));
        bottom.splice(pos, 0, panelId);
      }

      const norm = normalizeRightDock(
        top,
        targetSlot === "top" ? panelId : s.rightDockTopActive,
        bottom,
        targetSlot === "bottom" ? panelId : s.rightDockBottomActive
      );

      // Keep question sub-panel placement in sync when dragging idea/answer/interactive inside right dock
      let ideaP = s.questionIdeaPlacement;
      let ansP = s.questionAnswerPlacement;
      let interP = s.questionInteractivePlacement;
      if (panelId === "question-idea") {
        ideaP = norm.rightDockTop.includes("question-idea")
          ? "right-dock-top"
          : "right-dock-bottom";
        saveQuestionPlacements(ideaP, ansP, interP);
      } else if (panelId === "question-answer") {
        ansP = norm.rightDockTop.includes("question-answer")
          ? "right-dock-top"
          : "right-dock-bottom";
        saveQuestionPlacements(ideaP, ansP, interP);
      } else if (panelId === "question-interactive") {
        interP = norm.rightDockTop.includes("question-interactive")
          ? "right-dock-top"
          : "right-dock-bottom";
        saveQuestionPlacements(ideaP, ansP, interP);
      }

      return {
        ...norm,
        rightCollapsed: false,
        questionIdeaPlacement: ideaP,
        questionAnswerPlacement: ansP,
        questionInteractivePlacement: interP,
      };
    }),

  removeRightDockPanel: (panelId) =>
    set((s) => {
      if (panelId === "chat" || panelId === "terminal") return s;
      const top = s.rightDockTop.filter((id) => id !== panelId);
      const bottom = s.rightDockBottom.filter((id) => id !== panelId);
      const norm = normalizeRightDock(
        top,
        s.rightDockTopActive,
        bottom,
        s.rightDockBottomActive
      );
      let ideaP = s.questionIdeaPlacement;
      let ansP = s.questionAnswerPlacement;
      let interP = s.questionInteractivePlacement;
      if (panelId === "question-idea" && ideaP.startsWith("right-dock-")) {
        ideaP = "inline";
        saveQuestionPlacements(ideaP, ansP, interP);
      } else if (panelId === "question-answer" && ansP.startsWith("right-dock-")) {
        ansP = "inline";
        saveQuestionPlacements(ideaP, ansP, interP);
      } else if (panelId === "question-interactive" && interP.startsWith("right-dock-")) {
        interP = "inline";
        saveQuestionPlacements(ideaP, ansP, interP);
      }
      return {
        ...norm,
        questionIdeaPlacement: ideaP,
        questionAnswerPlacement: ansP,
        questionInteractivePlacement: interP,
      };
    }),

  setDraggingDockPanel: (panelId) => {
    try {
      document.body.classList.toggle("org-dragging-overlay", Boolean(panelId));
    } catch {
      // Ignore
    }
    set({ draggingDockPanel: panelId });
  },

  revealRightDockPanel: (panelId) =>
    set((s) => {
      if (s.rightDockTop.includes(panelId)) {
        return { rightCollapsed: false, rightDockTopActive: panelId };
      }
      if (s.rightDockBottom.includes(panelId)) {
        return { rightCollapsed: false, rightDockBottomActive: panelId };
      }
      return { rightCollapsed: false };
    }),

  setQuestionPanelPlacement: (panel, placement) => {
    const dockId: RightDockPanelId =
      panel === "idea"
        ? "question-idea"
        : panel === "answer"
        ? "question-answer"
        : "question-interactive";
    const tabId =
      panel === "idea"
        ? "question-idea:active"
        : panel === "answer"
        ? "question-answer:active"
        : "question-interactive:active";
    const tabKind: TabKind =
      panel === "idea"
        ? "question-idea"
        : panel === "answer"
        ? "question-answer"
        : "question-interactive";
    const tabTitle =
      panel === "idea"
        ? "题目 · 想法"
        : panel === "answer"
        ? "题目 · 答案"
        : "题目 · 交互";

    const state = get();
    const nextIdea = panel === "idea" ? placement : state.questionIdeaPlacement;
    const nextAns = panel === "answer" ? placement : state.questionAnswerPlacement;
    const nextInter = panel === "interactive" ? placement : state.questionInteractivePlacement;
    saveQuestionPlacements(nextIdea, nextAns, nextInter);

    // 1. Sync Right Dock membership
    if (placement === "right-dock-top" || placement === "right-dock-bottom") {
      get().moveRightDockPanel(
        dockId,
        placement === "right-dock-top" ? "top" : "bottom"
      );
    } else {
      // Remove from right dock if previously docked there
      const top = state.rightDockTop.filter((id) => id !== dockId);
      const bottom = state.rightDockBottom.filter((id) => id !== dockId);
      const norm = normalizeRightDock(
        top,
        state.rightDockTopActive,
        bottom,
        state.rightDockBottomActive
      );
      set({
        ...norm,
        questionIdeaPlacement: nextIdea,
        questionAnswerPlacement: nextAns,
        questionInteractivePlacement: nextInter,
      });
    }

    // 2. Sync Main Split Tab if placement === "tab"
    if (placement === "tab") {
      const existing = findLeafWithTab(get().layoutRoot, tabId);
      if (existing) {
        get().setActiveTab(tabId, existing.id);
      } else {
        // Open side-by-side in a new right split if currently viewing ProblemsView, else active pane
        const activeLeaf = findLeaf(get().layoutRoot, get().focusedPaneId);
        const activeTab = activeLeaf?.tabs.find((t) => t.id === activeLeaf.activeTabId);
        if (activeLeaf && activeTab?.kind === "problems" && countLeaves(get().layoutRoot) === 1) {
          get().openTab({ id: tabId, kind: tabKind, title: tabTitle });
          get().moveTab(activeLeaf.id, tabId, activeLeaf.id, "right");
        } else {
          get().openTab({ id: tabId, kind: tabKind, title: tabTitle });
        }
      }
    } else {
      // Close standalone tab if it was open
      const existing = findLeafWithTab(get().layoutRoot, tabId);
      if (existing) {
        get().closeTab(tabId, existing.id);
      }
    }

    set({
      questionIdeaPlacement: nextIdea,
      questionAnswerPlacement: nextAns,
      questionInteractivePlacement: nextInter,
    });
  },

  setTerminalStatus: (status) =>
    set((s) => ({
      terminalConnected:
        status.connected !== undefined ? status.connected : s.terminalConnected,
      terminalBusy: status.busy,
      terminalProcess: status.process,
    })),

  openTab: (tab, targetPaneId) => {
    if (tab.kind === "settings") {
      set({ settingsModalOpen: true });
      return;
    }
    const { layoutRoot, focusedPaneId } = get();
    let destLeaf: LeafPaneNode | null = null;

    if (targetPaneId) {
      destLeaf = findLeaf(layoutRoot, targetPaneId);
    }
    if (!destLeaf && tab.kind === "welcome") {
      destLeaf = findLeafWithTab(layoutRoot, tab.id);
    }
    if (!destLeaf) {
      destLeaf = findLeaf(layoutRoot, focusedPaneId) ?? findFirstLeaf(layoutRoot);
    }

    const nextRoot = updateLeaf(layoutRoot, destLeaf.id, (leaf) => {
      const exists = leaf.tabs.some((t) => t.id === tab.id);
      return {
        ...leaf,
        tabs: exists
          ? leaf.tabs.map((t) => (t.id === tab.id ? { ...t, ...tab } : t))
          : [...leaf.tabs, tab],
        activeTabId: tab.id,
      };
    });

    set(resolveFocusState(nextRoot, destLeaf.id));
  },

  closeTab: (tabId, paneId) => {
    const {
      layoutRoot,
      focusedPaneId,
      questionIdeaPlacement,
      questionAnswerPlacement,
      questionInteractivePlacement,
    } = get();
    const updated = updateLeaf(layoutRoot, paneId, (leaf) => {
      const idx = leaf.tabs.findIndex((t) => t.id === tabId);
      if (idx === -1) return leaf;
      const nextTabs = leaf.tabs.filter((t) => t.id !== tabId);
      let nextActive = leaf.activeTabId;
      if (leaf.activeTabId === tabId) {
        const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? null;
        nextActive = fallback ? fallback.id : null;
      }
      return { ...leaf, tabs: nextTabs, activeTabId: nextActive };
    });

    const pruned = pruneEmptyLeaves(updated) ?? createEmptyRoot();
    const extra: Partial<WorkspaceState> = {};
    if (tabId === "question-idea:active" && questionIdeaPlacement === "tab") {
      extra.questionIdeaPlacement = "inline";
      saveQuestionPlacements("inline", questionAnswerPlacement, questionInteractivePlacement);
    }
    if (tabId === "question-answer:active" && questionAnswerPlacement === "tab") {
      extra.questionAnswerPlacement = "inline";
      saveQuestionPlacements(questionIdeaPlacement, "inline", questionInteractivePlacement);
    }
    if (tabId === "question-interactive:active" && questionInteractivePlacement === "tab") {
      extra.questionInteractivePlacement = "inline";
      saveQuestionPlacements(questionIdeaPlacement, questionAnswerPlacement, "inline");
    }
    set({ ...resolveFocusState(pruned, focusedPaneId), ...extra });
  },

  closeAllTabs: (paneId) => {
    const {
      layoutRoot,
      focusedPaneId,
      questionIdeaPlacement,
      questionAnswerPlacement,
      questionInteractivePlacement,
    } = get();

    let nextRoot: LayoutNode;
    let nextFocusId: string;
    if (paneId) {
      const updated = updateLeaf(layoutRoot, paneId, (leaf) => ({
        ...leaf,
        tabs: [],
        activeTabId: null,
      }));
      nextRoot = pruneEmptyLeaves(updated) ?? createEmptyRoot();
      nextFocusId = focusedPaneId;
    } else {
      nextRoot = createEmptyRoot();
      nextFocusId = nextRoot.id;
    }

    const extra: Partial<WorkspaceState> = {};
    const nextIdea =
      questionIdeaPlacement === "tab" && !findLeafWithTab(nextRoot, "question-idea:active")
        ? "inline"
        : questionIdeaPlacement;
    const nextAnswer =
      questionAnswerPlacement === "tab" && !findLeafWithTab(nextRoot, "question-answer:active")
        ? "inline"
        : questionAnswerPlacement;
    const nextInteractive =
      questionInteractivePlacement === "tab" &&
      !findLeafWithTab(nextRoot, "question-interactive:active")
        ? "inline"
        : questionInteractivePlacement;

    if (
      nextIdea !== questionIdeaPlacement ||
      nextAnswer !== questionAnswerPlacement ||
      nextInteractive !== questionInteractivePlacement
    ) {
      extra.questionIdeaPlacement = nextIdea;
      extra.questionAnswerPlacement = nextAnswer;
      extra.questionInteractivePlacement = nextInteractive;
      saveQuestionPlacements(nextIdea, nextAnswer, nextInteractive);
    }

    set({ ...resolveFocusState(nextRoot, nextFocusId), ...extra });
  },

  cycleTab: (direction) => {
    const { layoutRoot, focusedPaneId } = get();
    const leaf = findLeaf(layoutRoot, focusedPaneId) ?? findFirstLeaf(layoutRoot);
    if (!leaf || leaf.tabs.length <= 1) return;
    const curIdx = leaf.tabs.findIndex((t) => t.id === leaf.activeTabId);
    const start = curIdx === -1 ? 0 : curIdx;
    const nextIdx = (start + direction + leaf.tabs.length) % leaf.tabs.length;
    get().setActiveTab(leaf.tabs[nextIdx].id, leaf.id);
  },

  setActiveTab: (tabId, paneId) => {
    const { layoutRoot } = get();
    const nextRoot = updateLeaf(layoutRoot, paneId, (leaf) => {
      if (!leaf.tabs.some((t) => t.id === tabId)) return leaf;
      return { ...leaf, activeTabId: tabId };
    });
    set(resolveFocusState(nextRoot, paneId));
  },

  focusPane: (paneId) => {
    const { layoutRoot, focusedPaneId } = get();
    if (paneId === focusedPaneId) return;
    set(resolveFocusState(layoutRoot, paneId));
  },

  splitPane: (paneId, direction, tabId) => {
    const { layoutRoot } = get();
    const sourceLeaf = findLeaf(layoutRoot, paneId);
    if (!sourceLeaf || sourceLeaf.tabs.length === 0) return;

    const targetTab =
      sourceLeaf.tabs.find((t) => t.id === (tabId ?? sourceLeaf.activeTabId)) ??
      sourceLeaf.tabs[0];
    if (!targetTab) return;

    const newPaneId = makeNodeId("pane");
    const newLeaf: LeafPaneNode = {
      type: "leaf",
      id: newPaneId,
      tabs: [{ ...targetTab }],
      activeTabId: targetTab.id,
    };

    const splitNode: SplitPaneNode = {
      type: "split",
      id: makeNodeId("split"),
      direction,
      ratio: 0.5,
      first: sourceLeaf,
      second: newLeaf,
    };

    const nextRoot = replaceLeaf(layoutRoot, paneId, splitNode);
    set(resolveFocusState(nextRoot, newPaneId));
  },

  closePane: (paneId) => {
    const { layoutRoot, focusedPaneId } = get();
    if (countLeaves(layoutRoot) <= 1) return;
    const emptied = updateLeaf(layoutRoot, paneId, (leaf) => ({
      ...leaf,
      tabs: [],
      activeTabId: null,
    }));
    const pruned = pruneEmptyLeaves(emptied) ?? createDefaultRoot();
    set(resolveFocusState(pruned, focusedPaneId));
  },

  setSplitRatio: (splitId, ratio) => {
    set((s) => ({
      layoutRoot: updateSplitRatioNode(s.layoutRoot, splitId, ratio),
    }));
  },

  moveTab: (sourcePaneId, tabId, targetPaneId, zone, insertIndex) => {
    const { layoutRoot } = get();
    const sourceLeaf = findLeaf(layoutRoot, sourcePaneId);
    const targetLeaf = findLeaf(layoutRoot, targetPaneId);
    if (!sourceLeaf || !targetLeaf) return;

    const draggedTab = sourceLeaf.tabs.find((t) => t.id === tabId);
    if (!draggedTab) return;

    if (zone === "center" && sourcePaneId === targetPaneId) {
      if (insertIndex === undefined) {
        set(resolveFocusState(layoutRoot, targetPaneId));
        return;
      }
      const nextRoot = updateLeaf(layoutRoot, sourcePaneId, (leaf) => {
        const oldIdx = leaf.tabs.findIndex((t) => t.id === tabId);
        if (oldIdx === -1) return leaf;
        const copy = [...leaf.tabs];
        const [item] = copy.splice(oldIdx, 1);
        const adjusted = insertIndex > oldIdx ? insertIndex - 1 : insertIndex;
        const clamped = Math.max(0, Math.min(adjusted, copy.length));
        copy.splice(clamped, 0, item);
        return { ...leaf, tabs: copy, activeTabId: item.id };
      });
      set(resolveFocusState(nextRoot, targetPaneId));
      return;
    }

    if (zone === "center") {
      let nextRoot = updateLeaf(layoutRoot, sourcePaneId, (leaf) => {
        const idx = leaf.tabs.findIndex((t) => t.id === tabId);
        const nextTabs = leaf.tabs.filter((t) => t.id !== tabId);
        let nextActive = leaf.activeTabId;
        if (leaf.activeTabId === tabId) {
          const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? null;
          nextActive = fallback ? fallback.id : null;
        }
        return { ...leaf, tabs: nextTabs, activeTabId: nextActive };
      });

      nextRoot = updateLeaf(nextRoot, targetPaneId, (leaf) => {
        const filtered = leaf.tabs.filter((t) => t.id !== draggedTab.id);
        const pos =
          insertIndex === undefined
            ? filtered.length
            : Math.max(0, Math.min(insertIndex, filtered.length));
        const nextTabs = [...filtered];
        nextTabs.splice(pos, 0, draggedTab);
        return { ...leaf, tabs: nextTabs, activeTabId: draggedTab.id };
      });

      const pruned = pruneEmptyLeaves(nextRoot) ?? createDefaultRoot();
      set(resolveFocusState(pruned, targetPaneId));
      return;
    }

    if (sourcePaneId === targetPaneId && sourceLeaf.tabs.length <= 1) {
      return;
    }

    const afterRemove = updateLeaf(layoutRoot, sourcePaneId, (leaf) => {
      const idx = leaf.tabs.findIndex((t) => t.id === tabId);
      const nextTabs = leaf.tabs.filter((t) => t.id !== tabId);
      let nextActive = leaf.activeTabId;
      if (leaf.activeTabId === tabId) {
        const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? null;
        nextActive = fallback ? fallback.id : null;
      }
      return { ...leaf, tabs: nextTabs, activeTabId: nextActive };
    });

    const latestTarget = findLeaf(afterRemove, targetPaneId);
    if (!latestTarget) return;

    const newPaneId = makeNodeId("pane");
    const newLeaf: LeafPaneNode = {
      type: "leaf",
      id: newPaneId,
      tabs: [draggedTab],
      activeTabId: draggedTab.id,
    };

    const direction: SplitDirection =
      zone === "left" || zone === "right" ? "horizontal" : "vertical";
    const placeFirst = zone === "left" || zone === "top";

    const splitNode: SplitPaneNode = {
      type: "split",
      id: makeNodeId("split"),
      direction,
      ratio: 0.5,
      first: placeFirst ? newLeaf : latestTarget,
      second: placeFirst ? latestTarget : newLeaf,
    };

    const replaced = replaceLeaf(afterRemove, targetPaneId, splitNode);
    const pruned = pruneEmptyLeaves(replaced) ?? createDefaultRoot();
    set(resolveFocusState(pruned, newPaneId));
  },

  setDraggingTab: (drag) => {
    try {
      document.body.classList.toggle("org-dragging-overlay", Boolean(drag));
    } catch {
      // Ignore
    }
    set({ draggingTab: drag });
  },

  updateTabTitle: (tabId, title) =>
    set((s) => ({
      layoutRoot: mapLeaves(s.layoutRoot, (leaf) => ({
        ...leaf,
        tabs: leaf.tabs.map((t) => (t.id === tabId ? { ...t, title } : t)),
      })),
    })),

  setActiveSettingsSection: (section) => {
    try {
      window.localStorage.setItem(SETTINGS_SECTION_STORAGE_KEY, section);
    } catch {
      // Ignore
    }
    set({ activeSettingsSection: section });
  },

  openSettingsModal: (section) => {
    if (section) {
      try {
        window.localStorage.setItem(SETTINGS_SECTION_STORAGE_KEY, section);
      } catch {
        // Ignore
      }
      set({ activeSettingsSection: section, settingsModalOpen: true });
    } else {
      set({ settingsModalOpen: true });
    }
  },

  closeSettingsModal: () => set({ settingsModalOpen: false }),

  setSettingsScrollTop: (section, scrollTop) =>
    set((s) => ({
      settingsScrollTopBySection: {
        ...s.settingsScrollTopBySection,
        [section]: scrollTop,
      },
    })),

  focusBlock: (chapterId, blockId, chapterTitle, courseId, quoteText, quoteOffset) => {
    const tabId = `chapter:${chapterId}`;
    const existingLeaf = findLeafWithTab(get().layoutRoot, tabId);
    const existingTab = existingLeaf?.tabs.find((t) => t.id === tabId);
    get().openTab(
      {
        id: tabId,
        kind: "chapter",
        title: chapterTitle || existingTab?.title || "章节文档",
        chapterId,
        courseId: courseId ?? existingTab?.courseId,
      },
      existingLeaf?.id
    );
    set({
      highlightedBlock: { chapterId, blockId, quoteText, quoteOffset, nonce: Date.now() },
    });
  },

  addChatReference: (ref) => {
    get().revealRightDockPanel("chat");
    set((s) => {
      const already = s.pendingChatRefs.some(
        (r) => r.block_id === ref.block_id && r.quote_text === ref.quote_text
      );
      return {
        pendingChatRefs: already ? s.pendingChatRefs : [...s.pendingChatRefs, ref],
      };
    });
  },

  removeChatReference: (refId) =>
    set((s) => ({
      pendingChatRefs: s.pendingChatRefs.filter((r) => r.id !== refId),
    })),

  clearChatReferences: () => set({ pendingChatRefs: [] }),

  registerTerminalWriter: (fn) => set({ terminalWriter: fn }),

  sendToTerminal: (text) => {
    const state = get();
    if (state.terminalBusy) {
      void showTerminalBusyAlert(state.terminalProcess);
      return;
    }
    if (!state.terminalConnected || !state.terminalWriter) {
      state.revealRightDockPanel("terminal");
      void alertAction({
        title: "终端尚未连接，已阻断发送",
        description: "右侧终端尚未连接完成，本次命令未发送。请等待终端就绪后再试。",
      });
      return;
    }
    void apiFetch<{ connected: boolean; busy: boolean; process: string }>("/api/terminal/status")
      .then((status) => {
        get().setTerminalStatus(status);
        if (!status.connected) {
          void alertAction({
            title: "终端尚未连接，已阻断发送",
            description: "右侧终端尚未连接完成，本次命令未发送。",
          });
          return;
        }
        if (status.busy) {
          void showTerminalBusyAlert(status.process);
          return;
        }
        const cur = get();
        if (cur.terminalBusy || !cur.terminalConnected || !cur.terminalWriter) {
          if (cur.terminalBusy) void showTerminalBusyAlert(cur.terminalProcess);
          return;
        }
        cur.revealRightDockPanel("terminal");
        cur.terminalWriter(text);
      })
      .catch(() => {
        void alertAction({
          title: "无法确认终端状态，已阻断发送",
          description: "为防止冲撞正在运行的进程，本次命令未发送到终端，请稍后重试。",
        });
      });
  },
}));

// Debounced persistence of workspace layout (tabs, split tree, dock arrangement, sidebar sizes)
let _persistTimer: ReturnType<typeof setTimeout> | null = null;
useWorkspaceStore.subscribe((state, prev) => {
  const layoutChanged =
    state.layoutRoot !== prev.layoutRoot ||
    state.focusedPaneId !== prev.focusedPaneId ||
    state.leftWidth !== prev.leftWidth ||
    state.rightWidth !== prev.rightWidth ||
    state.leftCollapsed !== prev.leftCollapsed ||
    state.rightCollapsed !== prev.rightCollapsed ||
    state.rightSplitRatio !== prev.rightSplitRatio ||
    state.rightDockTop !== prev.rightDockTop ||
    state.rightDockTopActive !== prev.rightDockTopActive ||
    state.rightDockBottom !== prev.rightDockBottom ||
    state.rightDockBottomActive !== prev.rightDockBottomActive;
  if (!layoutChanged) return;

  if (_persistTimer) clearTimeout(_persistTimer);
  _persistTimer = setTimeout(() => {
    _persistTimer = null;
    const s = useWorkspaceStore.getState();
    const payload: PersistedWorkspaceLayout = {
      leftWidth: s.leftWidth,
      rightWidth: s.rightWidth,
      leftCollapsed: s.leftCollapsed,
      rightCollapsed: s.rightCollapsed,
      rightSplitRatio: s.rightSplitRatio,
      rightDockTop: s.rightDockTop,
      rightDockTopActive: s.rightDockTopActive,
      rightDockBottom: s.rightDockBottom,
      rightDockBottomActive: s.rightDockBottomActive,
      layoutRoot: s.layoutRoot,
      focusedPaneId: s.focusedPaneId,
    };
    try {
      window.localStorage.setItem(WORKSPACE_LAYOUT_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }, 200);
});
