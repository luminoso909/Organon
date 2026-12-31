import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  Database,
  Eye,
  EyeOff,
  FolderOpen,
  Info,
  KeyRound,
  Loader2,
  Palette,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Terminal as TerminalIcon,
  Trash2,
  Upload,
  User,
  Wrench,
  X,
} from "lucide-react";
import { apiFetch } from "@/api/client";
import { BUNDLED_CODE_THEMES, highlightCodeToHtml } from "@/lib/shikiHighlighter";
import {
  FONT_THEME_STACKS,
  isValidHex,
  THEME_PRESETS,
} from "@/lib/themeEngine";
import { confirmAction, showTerminalBusyAlert } from "@/stores/confirmStore";
import { useCourseStore } from "@/stores/courseStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import type {
  APIProviderConfig,
  CLICommand,
  CLIExecutionMode,
  FontTheme,
  GeneralSettings,
  ProfileSettings,
  RegisteredCLIAgent,
  SettingsResponse,
  TerminalShortcut,
  ThemeMode,
} from "@/types/api";

const PREVIEW_CODE = `// Organon — Eigenvalue quick check
const spectrum = (matrix: number[][]) => {
  return \`dim=\${matrix.length}, ready for derivation\`;
};`;

export function SettingsView({ onClose }: { onClose?: () => void } = {}) {
  const section = useWorkspaceStore((s) => s.activeSettingsSection);
  const setSection = useWorkspaceStore((s) => s.setActiveSettingsSection);
  const settingsScrollTopBySection = useWorkspaceStore((s) => s.settingsScrollTopBySection);
  const setSettingsScrollTop = useWorkspaceStore((s) => s.setSettingsScrollTop);
  const revealRightDockPanel = useWorkspaceStore((s) => s.revealRightDockPanel);
  const terminalConnected = useWorkspaceStore((s) => s.terminalConnected);
  const terminalBusy = useWorkspaceStore((s) => s.terminalBusy);
  const terminalProcess = useWorkspaceStore((s) => s.terminalProcess);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const {
    settings,
    effectiveMode,
    providerStatus,
    vecAvailable,
    mineruAvailable,
    legacyDataDir,
    about,
    saving,
    loadAbout,
    loaded,
    loadError,
    loadSettings,
    updateGeneral,
    updateProfile,
    uploadAvatar,
    deleteAvatar,
    updateAppearance,
    applyPreset,
    resetCurrentModeColors,
    updateModels,
    updateRag,
    setProviderApiKey,
    testProvider,
    applySettingsResponse,
  } = useSettingsStore();
  const openLocalFolder = useCourseStore((s) => s.openLocalFolder);

  const [generalDraft, setGeneralDraft] = useState<GeneralSettings>(settings.general);
  const [subPathsExpanded, setSubPathsExpanded] = useState(false);
  const [updateCheckMsg, setUpdateCheckMsg] = useState<string | null>(null);
  const [generalMsg, setGeneralMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [profileDraft, setProfileDraft] = useState<ProfileSettings>(
    settings.profile ?? { display_name: "", email: "", avatar_filename: "" }
  );
  const [profileMsg, setProfileMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const [codePreviewOpen, setCodePreviewOpen] = useState(true);
  const [advancedBindingsOpen, setAdvancedBindingsOpen] = useState(false);
  const [previewHtml, setPreviewHtml] = useState<string>("");
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [showKeyMap, setShowKeyMap] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; message: string; loading?: boolean }>
  >({});

  // Customizable Terminal Shortcuts & AI Install/Debug Assist state
  const [terminalDefaultCwd, setTerminalDefaultCwd] = useState<string>("");
  const [addingShortcut, setAddingShortcut] = useState(false);
  const [newShortcutLabel, setNewShortcutLabel] = useState("");
  const [newShortcutCommand, setNewShortcutCommand] = useState("");
  const [newShortcutNotes, setNewShortcutNotes] = useState("");
  const [editingShortcutId, setEditingShortcutId] = useState<string | null>(null);
  const [editShortcutDraft, setEditShortcutDraft] = useState<{
    label: string;
    command: string;
    notes: string;
  } | null>(null);
  const [shortcutTestingId, setShortcutTestingId] = useState<string | null>(null);
  const [shortcutAssistingId, setShortcutAssistingId] = useState<string | null>(null);
  const [shortcutError, setShortcutError] = useState<string | null>(null);
  const [shortcutFeedbackById, setShortcutFeedbackById] = useState<Record<string, string>>({});
  const [shortcutAssistPlans, setShortcutAssistPlans] = useState<
    Record<
      string,
      {
        summary: string;
        install_commands: string[];
        recommended_command: string;
        notes: string;
        script: string;
        used_ai: boolean;
      }
    >
  >({});

  // Auto-discovered CLI AI Engine state (Models section)
  const [discoveringCli, setDiscoveringCli] = useState(false);
  const [verifyingCliId, setVerifyingCliId] = useState<string | null>(null);
  const [customCliProbeInput, setCustomCliProbeInput] = useState("");
  const [cliDiscoverNotice, setCliDiscoverNotice] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [generatingShortcutsFromCli, setGeneratingShortcutsFromCli] = useState(false);
  const [shortcutNotice, setShortcutNotice] = useState<string | null>(null);
  const [pickingDataRoot, setPickingDataRoot] = useState(false);

  const { general, appearance, models } = settings;
  const profile = settings.profile ?? { display_name: "", email: "", avatar_filename: "" };
  const terminalShortcuts = models.terminal_shortcuts ?? [];
  const registeredCliAgents = models.registered_cli_agents ?? [];
  const activeSeed = effectiveMode === "dark" ? appearance.dark : appearance.light;
  const activeCodeTheme =
    effectiveMode === "dark" ? appearance.code_theme_dark : appearance.code_theme_light;

  useEffect(() => {
    if (section !== "terminal") return;
    apiFetch<{ default_cwd?: string }>("/api/terminal/status")
      .then((res) => {
        if (res.default_cwd) setTerminalDefaultCwd(res.default_cwd);
      })
      .catch(() => {});
  }, [
    section,
    general.data_root,
    general.courses_dir,
    general.kb_dir,
    general.library_dir,
    general.questions_dir,
    general.notes_dir,
    general.private_dir,
    general.archives_dir,
  ]);

  useEffect(() => {
    setGeneralDraft(general);
  }, [
    general.data_root,
    general.courses_dir,
    general.kb_dir,
    general.library_dir,
    general.questions_dir,
    general.notes_dir,
    general.private_dir,
    general.archives_dir,
  ]);

  useEffect(() => {
    setProfileDraft(profile);
  }, [profile.display_name, profile.email, profile.avatar_filename]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileMsg(null);
    const emailTrimmed = profileDraft.email.trim();
    if (emailTrimmed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrimmed)) {
      setProfileMsg({ ok: false, text: "邮箱格式不正确" });
      return;
    }
    try {
      await updateProfile({
        ...profileDraft,
        display_name: profileDraft.display_name.trim(),
        email: emailTrimmed,
      });
      setProfileMsg({ ok: true, text: "个人信息已保存" });
    } catch (err) {
      setProfileMsg({ ok: false, text: String(err) });
    }
  };

  const handleAvatarFileSelected = async (file: File | undefined) => {
    if (!file) return;
    setProfileMsg(null);
    if (file.size > 1024 * 1024) {
      setProfileMsg({ ok: false, text: "头像图片不能大于 1MB" });
      return;
    }
    setUploadingAvatar(true);
    try {
      await uploadAvatar(file);
      setProfileMsg({ ok: true, text: "头像已更新" });
    } catch (err) {
      setProfileMsg({ ok: false, text: String(err) });
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleRemoveAvatar = async () => {
    setProfileMsg(null);
    setUploadingAvatar(true);
    try {
      await deleteAvatar();
      setProfileMsg({ ok: true, text: "头像已移除" });
    } catch (err) {
      setProfileMsg({ ok: false, text: String(err) });
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    setGeneralMsg(null);
    try {
      const resp = await updateGeneral(generalDraft);
      setGeneralMsg({
        ok: true,
        text: resp.requires_restart
          ? "重启后切换整个工作区。当前数据和目录保持不变，已有工作区保留自身设置，不自动迁移数据。"
          : "路径已保存，原索引已保留。若已切换目录，请先迁移文件再手动刷新对应列表。",
      });
    } catch (err) {
      setGeneralMsg({ ok: false, text: String(err) });
    }
  };

  const handleOpenRoot = async (
    kind:
      | "data_root"
      | "courses_root"
      | "kb_root"
      | "library_root"
      | "questions_root"
      | "notes_root"
      | "private_root"
      | "archives_root"
  ) => {
    setGeneralMsg(null);
    try {
      await openLocalFolder(kind);
    } catch (err) {
      setGeneralMsg({ ok: false, text: String(err) });
    }
  };

  const handleDataRootChange = (nextRoot: string) => {
    const cleanRoot = nextRoot.replace(/[\\/]+$/, "");
    setGeneralDraft((prev) => ({
      ...prev,
      data_root: nextRoot,
      courses_dir: cleanRoot ? `${cleanRoot}/courses` : "",
      kb_dir: cleanRoot ? `${cleanRoot}/kb` : "",
      library_dir: cleanRoot ? `${cleanRoot}/library` : "",
      questions_dir: cleanRoot ? `${cleanRoot}/questions` : "",
      notes_dir: cleanRoot ? `${cleanRoot}/notes` : "",
      private_dir: cleanRoot ? `${cleanRoot}/private` : "",
      archives_dir: cleanRoot ? `${cleanRoot}/archives` : "",
    }));
  };

  const handlePickDataRoot = async () => {
    setPickingDataRoot(true);
    setGeneralMsg(null);
    try {
      const res = await apiFetch<{ cancelled: boolean; path: string }>("/api/fs/pick-folder", {
        method: "POST",
      });
      if (!res.cancelled && res.path) {
        handleDataRootChange(res.path);
      }
    } catch (err) {
      setGeneralMsg({ ok: false, text: String(err) });
    } finally {
      setPickingDataRoot(false);
    }
  };

  useEffect(() => {
    if (section === "about" && !about) {
      loadAbout();
    }
  }, [section, about, loadAbout]);

  useEffect(() => {
    const targetTop = settingsScrollTopBySection[section] ?? 0;
    const raf = window.requestAnimationFrame(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = targetTop;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [section]);

  useEffect(() => {
    let cancelled = false;
    highlightCodeToHtml(PREVIEW_CODE, "typescript", activeCodeTheme).then((html) => {
      if (!cancelled) setPreviewHtml(html);
    });
    return () => {
      cancelled = true;
    };
  }, [activeCodeTheme]);

  const handleSeedColorChange = (key: "background" | "foreground" | "accent", value: string) => {
    const modeKey = effectiveMode === "dark" ? "dark" : "light";
    const nextSeed = { ...appearance[modeKey], [key]: value };
    if (isValidHex(value)) {
      updateAppearance({ [modeKey]: nextSeed });
    }
  };

  const handleSaveProviderKey = async (providerId: string) => {
    const raw = (keyDrafts[providerId] ?? "").trim();
    if (!raw) return;
    await setProviderApiKey(providerId, raw);
    setKeyDrafts((prev) => ({ ...prev, [providerId]: "" }));
    setTestResults((prev) => ({
      ...prev,
      [providerId]: { ok: true, message: "API Key 已保存到本机（provider_secrets.json）" },
    }));
  };

  const handleClearProviderKey = async (providerId: string) => {
    await setProviderApiKey(providerId, "");
    setKeyDrafts((prev) => ({ ...prev, [providerId]: "" }));
    setTestResults((prev) => ({
      ...prev,
      [providerId]: { ok: false, message: "已清除手动填写的 API Key" },
    }));
  };

  const handleTestProvider = async (providerId: string) => {
    setTestResults((prev) => ({
      ...prev,
      [providerId]: { ok: false, message: "测试连接中...", loading: true },
    }));
    try {
      const pendingKey = (keyDrafts[providerId] ?? "").trim();
      if (pendingKey) {
        await setProviderApiKey(providerId, pendingKey);
        setKeyDrafts((prev) => ({ ...prev, [providerId]: "" }));
      }
      const res = await testProvider(providerId);
      setTestResults((prev) => ({ ...prev, [providerId]: res }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [providerId]: { ok: false, message: String(err) },
      }));
    }
  };

  const handleAddProvider = () => {
    const id = `custom-${Date.now().toString(36).slice(-4)}`;
    const next: APIProviderConfig = {
      id,
      name: "Custom OpenAI API",
      kind: "openai-compatible",
      base_url: "https://api.openai.com/v1",
      api_key_env: "OPENAI_API_KEY",
      models: ["gpt-4.1-mini"],
      enabled: true,
    };
    updateModels({ ...models, providers: [...models.providers, next] });
  };

  const handleUpdateProvider = (id: string, patch: Partial<APIProviderConfig>) => {
    updateModels({
      ...models,
      providers: models.providers.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    });
  };

  const handleDeleteProvider = (id: string) => {
    if (models.providers.length <= 1) return;
    updateModels({
      ...models,
      providers: models.providers.filter((p) => p.id !== id),
    });
  };

  // ---------- Custom Terminal Shortcuts Handlers ----------

  const persistShortcuts = async (next: TerminalShortcut[]) => {
    await updateModels({
      ...models,
      terminal_shortcuts: next,
    });
  };

  const handleGenerateShortcutsFromCli = async () => {
    setGeneratingShortcutsFromCli(true);
    setShortcutError(null);
    setShortcutNotice(null);
    try {
      const res = await apiFetch<{
        added_count: number;
        used_ai: boolean;
        message: string;
      }>("/api/terminal/shortcuts/generate-from-cli", {
        method: "POST",
      });
      await loadSettings();
      setShortcutNotice(res.message);
    } catch (err) {
      setShortcutError(String(err));
    } finally {
      setGeneratingShortcutsFromCli(false);
    }
  };

  const handleTestShortcut = async (
    shortcut: TerminalShortcut,
    baseList?: TerminalShortcut[]
  ) => {
    setShortcutTestingId(shortcut.id);
    setShortcutError(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        diagnosis: string;
        probe_output: string;
      }>("/api/terminal/shortcuts/test", {
        method: "POST",
        body: JSON.stringify({ label: shortcut.label, command: shortcut.command }),
      });
      const list = baseList ?? (useSettingsStore.getState().settings.models.terminal_shortcuts ?? []);
      const next = list.map((item) =>
        item.id === shortcut.id
          ? {
              ...item,
              verified: res.ok,
              last_test_ok: res.ok,
              last_test_output: res.diagnosis || res.probe_output,
            }
          : item
      );
      await persistShortcuts(next);
      return res;
    } catch (err) {
      setShortcutError(String(err));
      return null;
    } finally {
      setShortcutTestingId(null);
    }
  };

  const handleCreateShortcut = async (runTestAfter: boolean) => {
    const label = newShortcutLabel.trim();
    const command = newShortcutCommand.trim();
    if (!label || !command) {
      setShortcutError("请填写简写名称与终端执行命令");
      return;
    }
    setShortcutError(null);
    const created: TerminalShortcut = {
      id: `term-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      label,
      command,
      notes: newShortcutNotes.trim(),
      verified: false,
      last_test_ok: null,
      last_test_output: "",
    };
    const next = [...terminalShortcuts, created];
    await persistShortcuts(next);
    setNewShortcutLabel("");
    setNewShortcutCommand("");
    setNewShortcutNotes("");
    setAddingShortcut(false);

    if (runTestAfter) {
      const probe = await handleTestShortcut(created, next);
      if (probe && !probe.ok) {
        // Automatically invite AI to diagnose & provide install/debug steps when command is missing
        await handleAiAssistShortcut(created, probe.probe_output);
      }
    }
  };

  const handleSaveEditShortcut = async (id: string) => {
    if (!editShortcutDraft) return;
    const label = editShortcutDraft.label.trim();
    const command = editShortcutDraft.command.trim();
    if (!label || !command) return;
    const next = terminalShortcuts.map((s) =>
      s.id === id
        ? {
            ...s,
            label,
            command,
            notes: editShortcutDraft.notes.trim(),
            verified: false,
            last_test_ok: null,
          }
        : s
    );
    await persistShortcuts(next);
    setEditingShortcutId(null);
    setEditShortcutDraft(null);
  };

  const handleDeleteShortcut = async (shortcut: TerminalShortcut) => {
    const ok = await confirmAction({
      title: "删除终端快捷条目",
      description: `确认从右侧终端栏移除「${shortcut.label}」（命令：${shortcut.command}）？`,
      confirmLabel: "确认移除",
      danger: true,
    });
    if (!ok) return;
    await persistShortcuts(terminalShortcuts.filter((s) => s.id !== shortcut.id));
  };

  const handleAiAssistShortcut = async (
    shortcut: TerminalShortcut,
    overrideProbeOutput?: string
  ) => {
    setShortcutAssistingId(shortcut.id);
    setShortcutError(null);
    try {
      const res = await apiFetch<{
        summary: string;
        install_commands: string[];
        recommended_command: string;
        notes: string;
        script: string;
        used_ai: boolean;
      }>("/api/terminal/shortcuts/ai-assist", {
        method: "POST",
        body: JSON.stringify({
          label: shortcut.label,
          command: shortcut.command,
          probe_output: overrideProbeOutput ?? shortcut.last_test_output ?? "",
          user_feedback: shortcutFeedbackById[shortcut.id] ?? "",
        }),
      });
      setShortcutAssistPlans((prev) => ({ ...prev, [shortcut.id]: res }));
    } catch (err) {
      setShortcutError(String(err));
    } finally {
      setShortcutAssistingId(null);
    }
  };

  const handleRunAssistInTerminal = async (script: string) => {
    if (!script.trim()) return;
    if (terminalBusy) {
      void showTerminalBusyAlert(terminalProcess);
      setShortcutError(
        `当前右侧终端正在运行进程（${terminalProcess || "前台进程"}），已阻断发送。`
      );
      return;
    }
    const confirmed = await confirmAction({
      title: "确认将以下命令发送到终端？",
      description: script,
      confirmLabel: "发送并执行",
      danger: true,
    });
    if (!confirmed) return;

    try {
      const status = await apiFetch<{ connected: boolean; busy: boolean; process: string }>(
        "/api/terminal/status"
      );
      useWorkspaceStore.getState().setTerminalStatus(status);
      if (status.busy) {
        void showTerminalBusyAlert(status.process);
        setShortcutError(
          `当前右侧终端正在运行进程（${status.process || "前台进程"}），已阻断发送。`
        );
        return;
      }
    } catch {
      setShortcutError("无法确认终端状态，已阻断发送。");
      return;
    }

    const workspace = useWorkspaceStore.getState();
    workspace.revealRightDockPanel("terminal");
    if (
      workspace.terminalBusy ||
      !workspace.terminalConnected ||
      !workspace.terminalWriter?.(script + "\n")
    ) {
      if (workspace.terminalBusy) {
        void showTerminalBusyAlert(workspace.terminalProcess);
      }
      setShortcutError("终端未连接或正在运行其他任务，命令未发送。请检查后重试。");
      return;
    }
    setShortcutError(null);
  };

  const handleAdoptRecommendedCommand = async (shortcutId: string, recommended: string) => {
    const cleaned = recommended.trim();
    if (!cleaned) return;
    const next = terminalShortcuts.map((s) =>
      s.id === shortcutId ? { ...s, command: cleaned } : s
    );
    await persistShortcuts(next);
  };

  // ---------- Auto-Discover & Verify Local AI CLI Models ----------

  const handleDiscoverCliModels = async (verify: boolean) => {
    setDiscoveringCli(true);
    setCliDiscoverNotice(null);
    const extraCmds = customCliProbeInput
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      const res = await apiFetch<{
        discovered_count: number;
        verified_count: number;
        settings_response: SettingsResponse;
      }>("/api/models/cli/discover", {
        method: "POST",
        body: JSON.stringify({ verify, custom_commands: extraCmds }),
      });
      applySettingsResponse(res.settings_response);
      if (extraCmds.length > 0) setCustomCliProbeInput("");
      setCliDiscoverNotice({
        ok: true,
        text: verify
          ? `扫描完成：共发现 ${res.discovered_count} 个本机 AI CLI，其中 ${res.verified_count} 个实测通过可直接作为模型使用。`
          : `快速扫描完成：共发现 ${res.discovered_count} 个已安装的本机 AI CLI，可点击单条「调试验证」或「设为当前模型」。`,
      });
    } catch (err) {
      setCliDiscoverNotice({ ok: false, text: String(err) });
    } finally {
      setDiscoveringCli(false);
    }
  };

  const handleVerifySingleCli = async (agent: RegisteredCLIAgent) => {
    setVerifyingCliId(agent.id);
    setCliDiscoverNotice(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        output: string;
        settings_response: SettingsResponse;
      }>(`/api/models/cli/${encodeURIComponent(agent.id)}/verify`, {
        method: "POST",
      });
      applySettingsResponse(res.settings_response);
      setCliDiscoverNotice({
        ok: res.ok,
        text: res.ok
          ? `${agent.name}（${agent.command}）实测通过，可直接设为当前生成模型。`
          : `${agent.name}（${agent.command}）调试未通过：${res.output}`,
      });
    } catch (err) {
      setCliDiscoverNotice({ ok: false, text: String(err) });
    } finally {
      setVerifyingCliId(null);
    }
  };

  const handleRemoveRegisteredCli = async (agent: RegisteredCLIAgent) => {
    const ok = await confirmAction({
      title: "移除已注册 CLI 模型",
      description: `确认从模型列表中移除「${agent.name} (${agent.command})」？下次自动扫描时如仍安装在本机仍可重新发现。`,
      confirmLabel: "确认移除",
      danger: true,
    });
    if (!ok) return;
    await updateModels({
      ...models,
      registered_cli_agents: registeredCliAgents.filter((a) => a.id !== agent.id),
    });
  };

  if (!loaded) {
    return (
      <div className="p-6 text-sm" role="status">
        {loadError ? (
          <>
            <p>读取设置失败，已暂停编辑。{loadError}</p>
            <button type="button" className="mt-3 underline" onClick={loadSettings}>重新加载设置</button>
          </>
        ) : "正在读取设置…"}
      </div>
    );
  }

  const SECTION_META: Record<
    "general" | "appearance" | "rag" | "models" | "terminal" | "about",
    { title: string; desc: string }
  > = {
    general: { title: "常规", desc: "配置个人信息、默认数据目录与各模块存储路径。" },
    appearance: { title: "外观", desc: "配置主题配色、字体字号、代码高亮与空白页问候语。" },
    rag: { title: "知识库", desc: "配置向量检索参数与文档解析引擎。" },
    models: { title: "模型", desc: "配置主模型、CLI 引擎、分场景链路与 API Providers。" },
    terminal: { title: "终端", desc: "管理右侧终端的快捷命令与执行控制。" },
    about: { title: "关于", desc: "查看 Organon 版本、依赖库与开源许可信息。" },
  };
  const currentMeta = SECTION_META[section] ?? SECTION_META.general;

  return (
    <div className="h-full flex min-h-0 overflow-hidden" style={{ background: "var(--org-surface)" }}>
      {/* Left Navigation Sidebar */}
      <aside
        className="w-52 shrink-0 border-r flex flex-col py-4 px-3 gap-1 overflow-y-auto select-none"
        style={{ background: "var(--org-bg)", borderColor: "var(--org-border)" }}
      >
        <div
          className="px-2.5 pb-2 text-[11px] font-semibold tracking-wide"
          style={{ color: "var(--org-muted)" }}
        >
          偏好设置
        </div>
        {(
          [
            ["general", "常规", SlidersHorizontal],
            ["appearance", "外观", Palette],
            ["rag", "知识库", Database],
            ["models", "模型", Cpu],
            ["terminal", "终端", TerminalIcon],
            ["about", "关于", Info],
          ] as const
        ).map(([id, label, Icon]) => {
          const active = section === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer text-left"
              style={{
                background: active ? "var(--org-accent-soft)" : "transparent",
                color: active ? "var(--org-accent)" : "var(--org-fg)",
              }}
            >
              <Icon className="w-4 h-4 shrink-0 opacity-85" />
              <span>{label}</span>
            </button>
          );
        })}

        {saving && (
          <div
            className="mt-auto pt-3 px-2.5 text-[11px]"
            style={{ color: "var(--org-muted)" }}
          >
            正在保存...
          </div>
        )}
      </aside>

      {/* Right Content Pane */}
      <div className="flex-1 min-w-0 flex flex-col min-h-0">
        <div
          className="px-8 pt-6 pb-4 border-b flex items-start justify-between gap-4 shrink-0"
          style={{ borderColor: "var(--org-border)" }}
        >
          <div className="min-w-0">
            <h1 className="text-xl font-semibold tracking-tight">{currentMeta.title}</h1>
            <p className="text-xs mt-1" style={{ color: "var(--org-muted)" }}>
              {currentMeta.desc}
            </p>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="关闭设置"
              className="w-8 h-8 rounded-full border flex items-center justify-center cursor-pointer transition-colors hover:bg-[var(--org-hover)] shrink-0"
              style={{
                background: "var(--org-surface)",
                borderColor: "var(--org-border)",
                color: "var(--org-muted)",
              }}
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div
          ref={scrollRef}
          onScroll={(e) => setSettingsScrollTop(section, e.currentTarget.scrollTop)}
          className="flex-1 min-h-0 overflow-y-auto px-8 py-6"
        >
          <div className="max-w-3xl space-y-6 pb-8">

        {/* GENERAL */}
        {section === "general" && (
          <div className="space-y-6">
            {/* Personal Profile Section */}
            <form onSubmit={handleSaveProfile} className="space-y-3">
              <h2 className="text-sm font-semibold">个人信息</h2>

              <div
                className="rounded-xl border p-5 space-y-4"
                style={{ background: "var(--org-surface)" }}
              >
                {/* Avatar Upload Row */}
                <div className="flex flex-wrap items-center gap-4">
                  <div
                    className="w-16 h-16 rounded-full border overflow-hidden flex items-center justify-center shrink-0"
                    style={{
                      background: "var(--org-accent-soft)",
                      color: "var(--org-accent)",
                    }}
                  >
                    {profile.avatar_filename ? (
                      <img
                        src={`/api/settings/profile/avatar?v=${encodeURIComponent(
                          profile.avatar_filename
                        )}`}
                        alt="用户头像"
                        className="w-full h-full object-cover"
                      />
                    ) : profileDraft.display_name.trim() ? (
                      <span className="text-xl font-semibold">
                        {profileDraft.display_name.trim().slice(0, 1).toUpperCase()}
                      </span>
                    ) : (
                      <User className="w-7 h-7" />
                    )}
                  </div>

                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        ref={avatarInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        className="hidden"
                        onChange={(e) => {
                          handleAvatarFileSelected(e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                      <button
                        type="button"
                        disabled={uploadingAvatar}
                        onClick={() => avatarInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-50"
                        style={{ background: "var(--org-surface-subtle)" }}
                      >
                        {uploadingAvatar ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Upload className="w-3.5 h-3.5" />
                        )}
                        上传头像
                      </button>
                      {profile.avatar_filename && (
                        <button
                          type="button"
                          disabled={uploadingAvatar}
                          onClick={handleRemoveAvatar}
                          className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer hover:border-red-300 hover:text-red-600 disabled:opacity-50"
                          style={{
                            background: "var(--org-surface)",
                            color: "var(--org-muted)",
                          }}
                        >
                          移除
                        </button>
                      )}
                    </div>
                    <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                      支持 PNG / JPG / WebP，不超过 1MB
                    </div>
                  </div>
                </div>

                {/* Display Name & Email Inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t">
                  <label className="space-y-1.5">
                    <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
                      个人名称
                    </span>
                    <input
                      value={profileDraft.display_name}
                      onChange={(e) =>
                        setProfileDraft((prev) => ({ ...prev, display_name: e.target.value }))
                      }
                      placeholder="输入你的称呼或姓名"
                      className="w-full px-3.5 py-2 rounded-lg border text-sm font-mono outline-none focus:border-[var(--org-accent)]"
                      style={{ background: "var(--org-surface-subtle)" }}
                    />
                  </label>

                  <label className="space-y-1.5">
                    <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
                      邮箱
                    </span>
                    <input
                      type="email"
                      value={profileDraft.email}
                      onChange={(e) =>
                        setProfileDraft((prev) => ({ ...prev, email: e.target.value }))
                      }
                      placeholder="name@example.com"
                      className="w-full px-3.5 py-2 rounded-lg border text-sm font-mono outline-none focus:border-[var(--org-accent)]"
                      style={{ background: "var(--org-surface-subtle)" }}
                    />
                  </label>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium cursor-pointer"
                  style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                >
                  <Save className="w-4 h-4" />
                  保存
                </button>
              </div>

              {profileMsg && (
                <div
                  className="text-sm px-4 py-2.5 rounded-xl border"
                  style={{
                    background: profileMsg.ok
                      ? "var(--org-accent-soft)"
                      : "rgba(239, 68, 68, 0.08)",
                    borderColor: profileMsg.ok ? "var(--org-accent-ring)" : "#FCA5A5",
                    color: profileMsg.ok ? "var(--org-accent)" : "#DC2626",
                  }}
                >
                  {profileMsg.text}
                </div>
              )}
            </form>

            {/* Default Local Storage Paths */}
            <form onSubmit={handleSaveGeneral} className="space-y-5">
            <section className="space-y-3">
              <h2 className="text-sm font-semibold">默认本地存储路径</h2>

              {legacyDataDir && (
                <div
                  className="rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed"
                  style={{
                    background: "rgba(245, 158, 11, 0.08)",
                    borderColor: "rgba(245, 158, 11, 0.35)",
                    color: "#B45309",
                  }}
                >
                  检测到旧版数据目录 <span className="font-mono">{legacyDataDir}</span>
                  （含原有数据库）。如需沿用旧数据，可将「默认总存储路径」切回该目录后重启应用，或手动迁移文件。
                </div>
              )}

              <div
                className="rounded-xl border divide-y overflow-hidden"
                style={{ background: "var(--org-surface)" }}
              >
                {/* Unified Default Root Path */}
                <div className="p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-medium">默认总存储路径</div>
                      <div className="text-xs mt-0.5" style={{ color: "var(--org-muted)" }}>
                        修改总路径后，下方各模块子目录将自动定位并创建（若已存在则直接读取）
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={pickingDataRoot}
                        onClick={handlePickDataRoot}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-50"
                        style={{ background: "var(--org-surface-subtle)" }}
                      >
                        {pickingDataRoot ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FolderOpen className="w-3.5 h-3.5" />
                        )}
                        切换目录
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenRoot("data_root")}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)]"
                        style={{ background: "var(--org-surface-subtle)" }}
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        打开目录
                      </button>
                    </div>
                  </div>
                  <input
                    value={generalDraft.data_root ?? ""}
                    onChange={(e) => handleDataRootChange(e.target.value)}
                    placeholder="例如 ~/.organon/data"
                    className="w-full px-3.5 py-2 rounded-lg border font-mono text-xs outline-none focus:border-[var(--org-accent)]"
                    style={{ background: "var(--org-surface-subtle)" }}
                  />
                </div>

                {/* Collapsible Per-Module Sub-Paths */}
                <div>
                  <button
                    type="button"
                    onClick={() => setSubPathsExpanded((v) => !v)}
                    className="w-full px-4 py-3 flex items-center justify-between text-xs font-medium cursor-pointer hover:bg-[var(--org-hover)] transition-colors"
                    style={{ color: "var(--org-muted)" }}
                  >
                    <span>展开自定义各模块路径（学习 · 知识库 · 资料库 · 练习题 · 笔记 · 个人 · 归档）</span>
                    <span className="font-mono">{subPathsExpanded ? "收起 ▲" : "展开 ▼"}</span>
                  </button>

                  {subPathsExpanded && (
                    <div className="divide-y border-t">
                      {(
                        [
                          ["courses_dir", "学习路径（courses）", "courses_root"],
                          ["kb_dir", "知识库路径（kb）", "kb_root"],
                          ["library_dir", "资料库路径（library）", "library_root"],
                          ["questions_dir", "练习题路径（questions）", "questions_root"],
                          ["notes_dir", "笔记路径（notes · 个人笔记）", "notes_root"],
                          ["private_dir", "个人路径（private · 日记预留）", "private_root"],
                          ["archives_dir", "归档路径（archives · 压缩包）", "archives_root"],
                        ] as const
                      ).map(([field, label, rootKind]) => (
                        <div key={field} className="p-4 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="text-xs font-medium">{label}</div>
                            <button
                              type="button"
                              onClick={() => handleOpenRoot(rootKind)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer shrink-0 hover:border-[var(--org-accent)]"
                              style={{ background: "var(--org-surface-subtle)" }}
                            >
                              <FolderOpen className="w-3.5 h-3.5" />
                              打开目录
                            </button>
                          </div>
                          <input
                            value={generalDraft[field] ?? ""}
                            onChange={(e) =>
                              setGeneralDraft((prev) => ({ ...prev, [field]: e.target.value }))
                            }
                            className="w-full px-3.5 py-2 rounded-lg border font-mono text-xs outline-none focus:border-[var(--org-accent)]"
                            style={{ background: "var(--org-surface-subtle)" }}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void updateGeneral({
                      ...settings.general,
                      onboarding_completed: false,
                    })
                  }
                  className="text-xs px-3 py-1.5 rounded-lg border cursor-pointer hover:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
                >
                  重新打开首次引导页
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-medium cursor-pointer shrink-0"
                  style={{ background: "var(--org-accent)", color: "var(--org-accent-fg)" }}
                >
                  <Save className="w-4 h-4" />
                  保存
                </button>
              </div>

              {generalMsg && (
                <div
                  className="text-sm px-4 py-2.5 rounded-xl border"
                  style={{
                    background: generalMsg.ok
                      ? "var(--org-accent-soft)"
                      : "rgba(239, 68, 68, 0.08)",
                    borderColor: generalMsg.ok ? "var(--org-accent-ring)" : "#FCA5A5",
                    color: generalMsg.ok ? "var(--org-accent)" : "#DC2626",
                  }}
                >
                  {generalMsg.text}
                </div>
              )}
            </section>
            </form>
          </div>
        )}

        {/* APPEARANCE */}
        {section === "appearance" && (
          <div className="space-y-6">
            {/* Mode Switch */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">显示模式</h2>
                <div
                  className="inline-flex p-0.5 rounded-lg border"
                  style={{ background: "var(--org-surface-subtle)" }}
                >
                  {(
                    [
                      ["light", "浅色"],
                      ["dark", "深色"],
                      ["system", "跟随系统"],
                    ] as [ThemeMode, string][]
                  ).map(([mode, label]) => {
                    const active = appearance.mode === mode;
                    return (
                      <button
                        key={mode}
                        onClick={() => updateAppearance({ mode })}
                        className="px-3 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors"
                        style={{
                          background: active ? "var(--org-surface)" : "transparent",
                          color: active ? "var(--org-fg)" : "var(--org-muted)",
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {/* Preset Palette Swatch Cards */}
            <section className="space-y-3">
              <h2 className="text-sm font-semibold">主题配色</h2>
              <div className="grid grid-cols-3 gap-3">
                {THEME_PRESETS.map((preset) => {
                  const selected = appearance.preset_id === preset.id;
                  return (
                    <button
                      key={preset.id}
                      onClick={() => applyPreset(preset.id)}
                      className="group flex flex-col items-center justify-center gap-2.5 p-4 rounded-xl border transition-all cursor-pointer text-center"
                      style={{
                        background: "var(--org-surface)",
                        borderColor: selected ? "var(--org-accent)" : "var(--org-border)",
                        boxShadow: selected ? "0 0 0 1px var(--org-accent)" : "none",
                      }}
                    >
                      <div className="flex items-center -space-x-1.5">
                        {preset.swatches.map((hex, i) => (
                          <span
                            key={i}
                            className="w-6 h-6 rounded-full border-2 shadow-xs"
                            style={{
                              backgroundColor: hex,
                              borderColor: "var(--org-surface)",
                            }}
                          />
                        ))}
                      </div>
                      <div>
                        <div className="text-sm font-medium leading-tight">{preset.label}</div>
                        <div className="text-[11px] mt-0.5" style={{ color: "var(--org-muted)" }}>
                          {preset.subtitle}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Markdown Tinted Switch */}
              <div
                className="flex items-center justify-between px-4 py-3.5 rounded-xl border"
                style={{ background: "var(--org-surface)" }}
              >
                <div className="text-sm font-medium">Markdown 分层配色</div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={appearance.markdown_tinted}
                  onClick={() =>
                    updateAppearance({ markdown_tinted: !appearance.markdown_tinted })
                  }
                  className="w-10 h-5.5 rounded-full relative transition-colors cursor-pointer shrink-0"
                  style={{
                    backgroundColor: appearance.markdown_tinted
                      ? "var(--org-accent)"
                      : "var(--org-border-strong)",
                  }}
                >
                  <span
                    className="block w-4 h-4 rounded-full bg-white shadow transition-transform absolute top-[3px]"
                    style={{
                      transform: appearance.markdown_tinted
                        ? "translateX(21px)"
                        : "translateX(3px)",
                    }}
                  />
                </button>
              </div>
            </section>

            {/* Minimal 3-Seed Color Customizer + Collapsible Code Preview (Screenshot 1 style) */}
            <section className="space-y-2.5">
              <h2 className="text-sm font-semibold">
                {effectiveMode === "dark" ? "深色主题" : "浅色主题"}微调（三色派生）
              </h2>
              <div
                className="rounded-xl border overflow-hidden divide-y"
                style={{ background: "var(--org-surface)" }}
              >
                {/* Preset Row */}
                <div className="flex items-center justify-between px-4 py-3">
                  <span className="text-sm">预设</span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => resetCurrentModeColors()}
                      title="还原为当前预设默认三色"
                      className="p-1.5 rounded-md hover:opacity-80 cursor-pointer"
                      style={{ color: "var(--org-muted)" }}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                    <select
                      value={appearance.preset_id}
                      onChange={(e) => applyPreset(e.target.value)}
                      className="text-xs px-3 py-1.5 rounded-full border outline-none cursor-pointer"
                      style={{
                        background: "var(--org-surface-subtle)",
                        color: "var(--org-fg)",
                      }}
                    >
                      {THEME_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label} ({p.subtitle})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* 3 Seed Rows: Background / Foreground / Accent */}
                {(
                  [
                    ["background", "背景"],
                    ["foreground", "前景"],
                    ["accent", "强调色"],
                  ] as const
                ).map(([key, label]) => (
                  <SeedColorRow
                    key={`${effectiveMode}-${key}`}
                    label={label}
                    value={activeSeed[key]}
                    onChange={(hex) => handleSeedColorChange(key, hex)}
                  />
                ))}

                {/* Collapsible Code Preview */}
                <div>
                  <button
                    type="button"
                    onClick={() => setCodePreviewOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-4 py-2.5 text-xs font-medium cursor-pointer"
                    style={{
                      background: "var(--org-surface-subtle)",
                      color: "var(--org-muted)",
                    }}
                  >
                    <span className="flex items-center gap-1.5">
                      代码预览
                      {codePreviewOpen ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </span>
                    <span>{activeCodeTheme}（离线内置）</span>
                  </button>
                  {codePreviewOpen && (
                    <div
                      className="org-shiki border-t"
                      style={{ background: "var(--org-surface)" }}
                      dangerouslySetInnerHTML={{
                        __html: previewHtml || `<pre class="p-4 text-xs">${PREVIEW_CODE}</pre>`,
                      }}
                    />
                  )}
                </div>
              </div>
            </section>

            {/* Typography, Global UI Scale & Bundled Code Themes (Screenshot 2 row layout) */}
            <section className="space-y-3">
              <h2 className="text-sm font-semibold">界面尺寸、字号与内置代码主题</h2>
              <div
                className="rounded-xl border overflow-hidden divide-y"
                style={{ background: "var(--org-surface)" }}
              >
                {/* Font & Code Theme Selects */}
                <div className="grid grid-cols-2 gap-4 p-4">
                  <label className="space-y-1.5">
                    <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
                      字体主题
                    </span>
                    <select
                      value={appearance.font_theme}
                      onChange={(e) =>
                        updateAppearance({ font_theme: e.target.value as FontTheme })
                      }
                      className="w-full text-sm px-3 py-2 rounded-lg border outline-none cursor-pointer"
                      style={{ background: "var(--org-surface-subtle)" }}
                    >
                      {(Object.keys(FONT_THEME_STACKS) as FontTheme[]).map((key) => (
                        <option key={key} value={key}>
                          {FONT_THEME_STACKS[key].label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1.5">
                    <span className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
                      代码高亮主题（{effectiveMode === "dark" ? "深色" : "浅色"} · 离线打包）
                    </span>
                    <select
                      value={activeCodeTheme}
                      onChange={(e) =>
                        updateAppearance(
                          effectiveMode === "dark"
                            ? { code_theme_dark: e.target.value }
                            : { code_theme_light: e.target.value }
                        )
                      }
                      className="w-full text-sm px-3 py-2 rounded-lg border outline-none cursor-pointer"
                      style={{ background: "var(--org-surface-subtle)" }}
                    >
                      {BUNDLED_CODE_THEMES.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label} ({t.mode === "light" ? "浅" : "深"})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {/* One property per row: slider + integer input + unit */}
                <NumericSettingRow
                  label="界面整体尺寸"
                  value={appearance.ui_scale ?? 100}
                  min={85}
                  max={135}
                  unit="%"
                  onChange={(v) => updateAppearance({ ui_scale: v })}
                />
                <NumericSettingRow
                  label="内容块宽度"
                  value={appearance.content_width_pct ?? 50}
                  min={50}
                  max={100}
                  unit="%"
                  onChange={(v) => updateAppearance({ content_width_pct: v })}
                />
                <NumericSettingRow
                  label="界面字号"
                  value={appearance.font_size_ui}
                  min={12}
                  max={20}
                  unit="px"
                  onChange={(v) => updateAppearance({ font_size_ui: v })}
                />
                <NumericSettingRow
                  label="阅读区字号"
                  value={appearance.font_size_reading}
                  min={13}
                  max={24}
                  unit="px"
                  onChange={(v) => updateAppearance({ font_size_reading: v })}
                />
                <NumericSettingRow
                  label="代码与终端字号"
                  value={appearance.font_size_terminal}
                  min={11}
                  max={22}
                  unit="px"
                  onChange={(v) => updateAppearance({ font_size_terminal: v })}
                />
              </div>
            </section>

            {/* Empty Canvas Greeting Tagline */}
            <section className="space-y-2.5">
              <h2 className="text-sm font-semibold">空白页自定义寄语</h2>
              <div
                className="rounded-xl border p-4 space-y-2"
                style={{ background: "var(--org-surface)" }}
              >
                <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                  关闭全部标签页后，空白页第一行会向你的个人名称打招呼，第二行展示这句自定义寄语
                </div>
                <input
                  type="text"
                  value={appearance.empty_tagline ?? "今天想学点什么？"}
                  onChange={(e) => updateAppearance({ empty_tagline: e.target.value })}
                  placeholder="例如：今天想构建什么？ / 今天想学点什么？"
                  maxLength={120}
                  className="w-full px-3.5 py-2 rounded-lg border text-sm outline-none focus:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface-subtle)" }}
                />
              </div>
            </section>

            {/* Desktop Pet Reserved Slot */}
            <section
              className="rounded-xl border border-dashed px-4 py-3.5 flex items-center justify-between opacity-75"
              style={{ background: "var(--org-surface-subtle)" }}
            >
              <div className="flex items-center gap-2.5">
                <Sparkles className="w-4 h-4" style={{ color: "var(--org-accent)" }} />
                <span className="text-sm font-medium">桌宠</span>
              </div>
              <span
                className="text-[11px] px-2.5 py-0.5 rounded-full border"
                style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
              >
                Coming Soon
              </span>
            </section>
          </div>
        )}

        {/* RAG / KNOWLEDGE BASE */}
        {section === "rag" && (() => {
          const rag = settings.rag ?? {
            top_k: 8,
            chapter_top_k: 8,
            question_top_k: 8,
            chat_top_k: 6,
            auto_refresh_before_generation: true,
            enable_doc_diversity: true,
            mineru_enabled: false,
            mineru_command: "mineru",
          };
          const patchRag = (patch: Partial<typeof rag>) => {
            void updateRag({ ...rag, ...patch });
          };
          return (
            <div className="space-y-6">
              {/* KB Disk Directory */}
              <section className="space-y-2.5">
                <h2 className="text-sm font-semibold">本机 RAG 知识库目录</h2>
                <div
                  className="rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3"
                  style={{ background: "var(--org-surface)" }}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-mono break-all">
                      {settings.general.kb_dir || "未配置"}
                    </div>
                    <div className="text-[11px]" style={{ color: "var(--org-muted)" }}>
                      存放知识库原始文件、解析 Markdown、目录树与网页归档
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleOpenRoot("kb_root")}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer shrink-0 hover:border-[var(--org-accent)]"
                    style={{ background: "var(--org-surface-subtle)" }}
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    打开目录
                  </button>
                </div>
              </section>

              {/* Top-K Retrieval Settings */}
              <section className="space-y-2.5">
                <h2 className="text-sm font-semibold">单次检索召回片段数（top_k）</h2>
                <div
                  className="rounded-xl border p-4 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs"
                  style={{ background: "var(--org-surface)" }}
                >
                  {(
                    [
                      ["top_k", "默认 / 大纲检索 top_k", 1, 30],
                      ["chapter_top_k", "章节生成检索 top_k", 1, 30],
                      ["question_top_k", "练习题生成检索 top_k", 1, 30],
                      ["chat_top_k", "伴读 Chat 检索 top_k", 1, 20],
                    ] as const
                  ).map(([key, label, min, max]) => (
                    <label key={key} className="space-y-1.5">
                      <span className="font-medium" style={{ color: "var(--org-muted)" }}>
                        {label}
                      </span>
                      <input
                        type="number"
                        min={min}
                        max={max}
                        value={rag[key]}
                        onChange={(e) => {
                          const v = parseInt(e.target.value, 10);
                          if (!Number.isNaN(v)) {
                            patchRag({ [key]: Math.max(min, Math.min(max, v)) });
                          }
                        }}
                        className="w-full px-3 py-2 rounded-lg border font-mono text-sm outline-none focus:border-[var(--org-accent)]"
                        style={{ background: "var(--org-surface-subtle)" }}
                      />
                    </label>
                  ))}
                </div>
              </section>

              {/* Auto-Refresh & Multi-Doc Diversity */}
              <section className="space-y-2.5">
                <h2 className="text-sm font-semibold">同步与多文档覆盖策略</h2>
                <div
                  className="rounded-xl border divide-y overflow-hidden"
                  style={{ background: "var(--org-surface)" }}
                >
                  <label className="flex items-center justify-between gap-4 px-4 py-3.5 cursor-pointer">
                    <div className="space-y-0.5">
                      <div className="text-sm font-medium">生成 / 重生成前自动刷新 RAG 仓库</div>
                      <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                        生成大纲、章节、练习题前自动与本地目录同步，清理已删文件确保检索状态最新
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={rag.auto_refresh_before_generation}
                      onChange={(e) =>
                        patchRag({ auto_refresh_before_generation: e.target.checked })
                      }
                      className="w-4 h-4 shrink-0 cursor-pointer"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-4 px-4 py-3.5 cursor-pointer">
                    <div className="space-y-0.5">
                      <div className="text-sm font-medium">多文档多样性配额召回</div>
                      <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                        同类别挂载多份教材（3~8+ 份）时动态放大候选池并按文档轮询保底，避免新书被挤出
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={rag.enable_doc_diversity}
                      onChange={(e) => patchRag({ enable_doc_diversity: e.target.checked })}
                      className="w-4 h-4 shrink-0 cursor-pointer"
                    />
                  </label>
                </div>
              </section>

              {/* Scanned PDF MinerU OCR Fallback */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold">扫描版 PDF 自动 OCR（MinerU）</h2>
                  <span
                    className="text-xs px-2.5 py-0.5 rounded-full"
                    style={{
                      background: mineruAvailable
                        ? "var(--org-accent-soft)"
                        : "var(--org-surface-subtle)",
                      color: mineruAvailable ? "var(--org-accent)" : "var(--org-muted)",
                    }}
                  >
                    {mineruAvailable ? "本机 MinerU 已就绪" : "未检测到 mineru 命令"}
                  </span>
                </div>
                <div
                  className="rounded-xl border p-4 space-y-3"
                  style={{ background: "var(--org-surface)" }}
                >
                  <label className="flex items-center justify-between gap-4 cursor-pointer">
                    <div className="space-y-0.5">
                      <div className="text-sm font-medium">遇到扫描版 PDF 时自动调用 MinerU 兜底</div>
                      <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                        当 PDF 平均每页可提取文本极少时自动走本机 MinerU 解析公式、表格并裁切图表到 images/
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={rag.mineru_enabled}
                      onChange={(e) => patchRag({ mineru_enabled: e.target.checked })}
                      className="w-4 h-4 shrink-0 cursor-pointer"
                    />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span style={{ color: "var(--org-muted)" }}>MinerU 可执行命令</span>
                    <input
                      value={rag.mineru_command}
                      onChange={(e) => patchRag({ mineru_command: e.target.value })}
                      placeholder="mineru"
                      className="w-full px-3 py-1.5 rounded-lg border font-mono text-xs outline-none focus:border-[var(--org-accent)]"
                      style={{ background: "var(--org-surface-subtle)" }}
                    />
                  </label>
                </div>
              </section>
            </div>
          );
        })()}

        {/* MODELS & CLI REGISTRY */}
        {section === "models" && (
          <div className="space-y-6">
            {/* Unified Active Model Selector */}
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold">当前使用模型</h2>
                <span
                  className="text-xs font-mono px-2.5 py-1 rounded-full shrink-0"
                  style={{
                    background: "var(--org-accent-soft)",
                    color: "var(--org-accent)",
                  }}
                >
                  {models.bindings.active_engine === "cli"
                    ? `CLI · ${models.bindings.active_cli} (${
                        models.bindings.cli_execution_mode === "terminal"
                          ? "右侧终端"
                          : "后台静默"
                      })`
                    : `${
                        models.providers.find((p) => p.id === models.bindings.active_provider_id)
                          ?.name ?? models.bindings.active_provider_id
                      } · ${models.bindings.active_model}`}
                </span>
              </div>

              <div
                className="rounded-xl border p-4 space-y-4"
                style={{ background: "var(--org-surface)" }}
              >

              {/* Unified Select */}
              <div className="space-y-1.5">
                <label className="text-xs font-medium block" style={{ color: "var(--org-muted)" }}>
                  选择当前主生成模型 / CLI 引擎
                </label>
                <select
                  value={
                    models.bindings.active_engine === "cli"
                      ? `cli::${models.bindings.active_cli}`
                      : `api::${models.bindings.active_provider_id}::${models.bindings.active_model}`
                  }
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val.startsWith("cli::")) {
                      const cliCmd = val.slice(5) as CLICommand;
                      updateModels({
                        ...models,
                        bindings: {
                          ...models.bindings,
                          use_role_overrides: false,
                          active_engine: "cli",
                          active_cli: cliCmd,
                          preferred_cli: cliCmd,
                        },
                      });
                    } else if (val.startsWith("api::")) {
                      const [, pid, ...rest] = val.split("::");
                      const modelName = rest.join("::");
                      updateModels({
                        ...models,
                        bindings: {
                          ...models.bindings,
                          use_role_overrides: false,
                          active_engine: "api",
                          active_provider_id: pid,
                          active_model: modelName,
                          outline_provider_id: pid,
                          outline_model: modelName,
                          chapter_provider_id: pid,
                          chapter_model: modelName,
                          chat_provider_id: models.bindings.chat_override_api
                            ? models.bindings.chat_provider_id
                            : pid,
                          chat_model: models.bindings.chat_override_api
                            ? models.bindings.chat_model
                            : modelName,
                        },
                      });
                    }
                  }}
                  className="w-full px-3.5 py-2.5 rounded-xl border text-sm font-medium outline-none cursor-pointer focus:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface-subtle)" }}
                >
                  <optgroup label="Direct API 模型">
                    {models.providers.flatMap((p) =>
                      (p.models.length > 0 ? p.models : ["default"]).map((m) => (
                        <option key={`api::${p.id}::${m}`} value={`api::${p.id}::${m}`}>
                          {p.name} — {m}
                        </option>
                      ))
                    )}
                  </optgroup>
                  <optgroup label="本机已发现 AI CLI 引擎">
                    {registeredCliAgents.length === 0 ? (
                      <option value={`cli::${models.bindings.active_cli || "agy"}`}>
                        CLI · {models.bindings.active_cli || "agy"}（请先在下方自动扫描本机 CLI）
                      </option>
                    ) : (
                      registeredCliAgents.map((agent) => (
                        <option key={`cli::${agent.command}`} value={`cli::${agent.command}`}>
                          CLI · {agent.name} ({agent.command})
                          {agent.verified_ok === true
                            ? " · 实测可用"
                            : agent.verified_ok === false
                            ? " · 待排查"
                            : " · 已检测到"}
                        </option>
                      ))
                    )}
                  </optgroup>
                </select>
              </div>

              {/* CLI Execution Mode Switcher (shown whenever CLI is active) */}
              {models.bindings.active_engine === "cli" && (
                <div className="space-y-3 pt-1">
                  <div className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
                    CLI 执行媒介
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {(
                      [
                        [
                          "headless",
                          "后台静默流式（Headless CLI）",
                          "后端直接调原生 CLI（无需 API Key），点击生成按钮后逐块流式渲染、自动格式清洗与全章审计",
                        ],
                        [
                          "terminal",
                          "经由右侧终端执行（Terminal PTY）",
                          "自动派发任务到右侧交互终端运行 CLI，全程可见思考/验算并随时人工接管，写盘后主界面自动热刷新",
                        ],
                      ] as [CLIExecutionMode, string, string][]
                    ).map(([mode, title, desc]) => {
                      const active = models.bindings.cli_execution_mode === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() =>
                            updateModels({
                              ...models,
                              bindings: { ...models.bindings, cli_execution_mode: mode },
                            })
                          }
                          className="p-3.5 rounded-xl border text-left cursor-pointer transition-all space-y-1"
                          style={{
                            background: active
                              ? "var(--org-accent-soft)"
                              : "var(--org-surface-subtle)",
                            borderColor: active ? "var(--org-accent)" : "var(--org-border)",
                          }}
                        >
                          <div
                            className="text-xs font-semibold flex items-center justify-between"
                            style={{ color: active ? "var(--org-accent)" : "var(--org-fg)" }}
                          >
                            <span>{title}</span>
                            {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                          </div>
                          <p
                            className="text-[11px] leading-relaxed"
                            style={{ color: "var(--org-muted)" }}
                          >
                            {desc}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  {/* 2. Chat Model · 3. Practice Model · 4. Desktop Pet Model (Reserved) */}
                </div>
              )}

              {/* Split Model Chains: Chat / Practice / Desktop Pet (Reserved) */}
              <div className="pt-3 border-t space-y-2.5">
                <div className="text-xs font-medium" style={{ color: "var(--org-muted)" }}>
                  分场景模型链路（未单独指定时自动跟随上方主模型）
                </div>

                {/* Chat Model */}
                <div
                  className="rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3"
                  style={{ background: "var(--org-surface-subtle)" }}
                >
                  <label className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={models.bindings.chat_override_api}
                      onChange={(e) =>
                        updateModels({
                          ...models,
                          bindings: {
                            ...models.bindings,
                            chat_override_api: e.target.checked,
                          },
                        })
                      }
                    />
                    <span className="font-medium">Chat 模型</span>
                    <span style={{ color: "var(--org-muted)" }}>侧边伴读 Chat 与快速回复</span>
                  </label>
                  {models.bindings.chat_override_api ? (
                    <select
                      value={`${models.bindings.chat_provider_id}::${models.bindings.chat_model}`}
                      onChange={(e) => {
                        const [pid, ...rest] = e.target.value.split("::");
                        updateModels({
                          ...models,
                          bindings: {
                            ...models.bindings,
                            chat_provider_id: pid,
                            chat_model: rest.join("::"),
                          },
                        });
                      }}
                      className="px-2.5 py-1 rounded-lg border text-xs font-mono outline-none cursor-pointer"
                      style={{ background: "var(--org-surface)" }}
                    >
                      {models.providers.flatMap((p) =>
                        (p.models.length > 0 ? p.models : ["default"]).map((m) => (
                          <option key={`${p.id}::${m}`} value={`${p.id}::${m}`}>
                            {p.name} · {m}
                          </option>
                        ))
                      )}
                    </select>
                  ) : (
                    <span className="text-[11px]" style={{ color: "var(--org-muted)" }}>
                      跟随主模型
                    </span>
                  )}
                </div>

                {/* Practice Model */}
                <div
                  className="rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3"
                  style={{ background: "var(--org-surface-subtle)" }}
                >
                  <label className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(models.bindings.practice_override_api)}
                      onChange={(e) =>
                        updateModels({
                          ...models,
                          bindings: {
                            ...models.bindings,
                            practice_override_api: e.target.checked,
                            practice_provider_id:
                              models.bindings.practice_provider_id ||
                              models.bindings.active_provider_id,
                            practice_model:
                              models.bindings.practice_model || models.bindings.active_model,
                          },
                        })
                      }
                    />
                    <span className="font-medium">练习题模型</span>
                    <span style={{ color: "var(--org-muted)" }}>
                      费曼反问、计算/简答评分与论述/推导/综合评价
                    </span>
                  </label>
                  {models.bindings.practice_override_api ? (
                    <select
                      value={`${
                        models.bindings.practice_provider_id || models.bindings.active_provider_id
                      }::${models.bindings.practice_model || models.bindings.active_model}`}
                      onChange={(e) => {
                        const [pid, ...rest] = e.target.value.split("::");
                        updateModels({
                          ...models,
                          bindings: {
                            ...models.bindings,
                            practice_provider_id: pid,
                            practice_model: rest.join("::"),
                          },
                        });
                      }}
                      className="px-2.5 py-1 rounded-lg border text-xs font-mono outline-none cursor-pointer"
                      style={{ background: "var(--org-surface)" }}
                    >
                      {models.providers.flatMap((p) =>
                        (p.models.length > 0 ? p.models : ["default"]).map((m) => (
                          <option key={`${p.id}::${m}`} value={`${p.id}::${m}`}>
                            {p.name} · {m}
                          </option>
                        ))
                      )}
                    </select>
                  ) : (
                    <span className="text-[11px]" style={{ color: "var(--org-muted)" }}>
                      跟随主模型
                    </span>
                  )}
                </div>

                {/* Desktop Pet Model (Reserved, not wired yet) */}
                <div
                  className="rounded-xl border border-dashed px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 opacity-80"
                  style={{ background: "var(--org-surface-subtle)" }}
                >
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-medium">桌宠模型</span>
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded-full"
                      style={{ background: "var(--org-surface)", color: "var(--org-muted)" }}
                    >
                      预留 · 暂未接入
                    </span>
                    <span style={{ color: "var(--org-muted)" }}>
                      后续接入桌宠交互时自动读取此链路配置
                    </span>
                  </div>
                  <select
                    disabled
                    value={`${
                      models.bindings.pet_provider_id || models.bindings.active_provider_id
                    }::${models.bindings.pet_model || models.bindings.active_model}`}
                    className="px-2.5 py-1 rounded-lg border text-xs font-mono outline-none opacity-60 cursor-not-allowed"
                    style={{ background: "var(--org-surface)" }}
                  >
                    {models.providers.flatMap((p) =>
                      (p.models.length > 0 ? p.models : ["default"]).map((m) => (
                        <option key={`${p.id}::${m}`} value={`${p.id}::${m}`}>
                          {p.name} · {m}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              {/* Collapsible Advanced Per-Role Overrides */}
              <div className="pt-1 border-t">
                <button
                  type="button"
                  onClick={() => setAdvancedBindingsOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer"
                  style={{ color: "var(--org-muted)" }}
                >
                  {advancedBindingsOpen ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  高级：按任务角色分别绑定不同模型（大纲 / 章节 / 伴读 Chat）
                </button>

                {advancedBindingsOpen && (
                  <div className="mt-3 space-y-3">
                    <label className="flex items-center gap-2 text-xs cursor-pointer">
                      <input
                        type="checkbox"
                        checked={models.bindings.use_role_overrides}
                        onChange={(e) =>
                          updateModels({
                            ...models,
                            bindings: {
                              ...models.bindings,
                              use_role_overrides: e.target.checked,
                            },
                          })
                        }
                      />
                      <span>启用分角色独立绑定（关闭则全部跟随上方统一「当前使用模型」）</span>
                    </label>

                    {models.bindings.use_role_overrides && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                        {(
                          [
                            ["outline_provider_id", "outline_model", "大纲规划模型"],
                            ["chapter_provider_id", "chapter_model", "章节与习题生成模型"],
                            ["chat_provider_id", "chat_model", "伴读 Chat 模型"],
                          ] as const
                        ).map(([pField, mField, label]) => (
                          <label key={mField} className="space-y-1">
                            <span style={{ color: "var(--org-muted)" }}>{label}</span>
                            <select
                              value={`${models.bindings[pField]}::${models.bindings[mField]}`}
                              onChange={(e) => {
                                const [pid, ...rest] = e.target.value.split("::");
                                updateModels({
                                  ...models,
                                  bindings: {
                                    ...models.bindings,
                                    [pField]: pid,
                                    [mField]: rest.join("::"),
                                  },
                                });
                              }}
                              className="w-full px-2.5 py-1.5 rounded-lg border font-mono text-xs outline-none cursor-pointer"
                              style={{ background: "var(--org-surface-subtle)" }}
                            >
                              {models.providers.flatMap((p) =>
                                (p.models.length > 0 ? p.models : ["default"]).map((m) => (
                                  <option key={`${p.id}::${m}`} value={`${p.id}::${m}`}>
                                    {p.name} · {m}
                                  </option>
                                ))
                              )}
                            </select>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
              </div>
            </section>

            {/* Direct API Providers */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">Direct API Providers</h2>
                <button
                  onClick={handleAddProvider}
                  className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded-lg border font-medium cursor-pointer"
                  style={{ background: "var(--org-surface)" }}
                >
                  <Plus className="w-3.5 h-3.5" />
                  新增 Provider
                </button>
              </div>

              <div className="space-y-3">
                {models.providers.map((p) => {
                  const runtime = providerStatus.find((s) => s.id === p.id);
                  const testRes = testResults[p.id];
                  const draftKey = keyDrafts[p.id] ?? "";
                  const showKey = !!showKeyMap[p.id];
                  const statusLabel =
                    runtime?.key_source === "direct"
                      ? `Key 已就绪（手动 · ${runtime.masked_key}）`
                      : runtime?.key_source === "env"
                      ? "Key 已就绪（环境变量）"
                      : runtime?.api_key_configured
                      ? "免 Key 就绪"
                      : "未配置 API Key";
                  return (
                    <div
                      key={p.id}
                      className="rounded-xl border p-4 space-y-3"
                      style={{ background: "var(--org-surface)" }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            value={p.name}
                            onChange={(e) => handleUpdateProvider(p.id, { name: e.target.value })}
                            className="text-sm font-semibold bg-transparent border-b border-transparent focus:border-[var(--org-accent)] outline-none"
                          />
                          <span
                            className="text-[11px] px-2 py-0.5 rounded-full"
                            style={{
                              background: runtime?.api_key_configured
                                ? "var(--org-accent-soft)"
                                : "var(--org-surface-subtle)",
                              color: runtime?.api_key_configured
                                ? "var(--org-accent)"
                                : "var(--org-muted)",
                            }}
                          >
                            {statusLabel}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            onClick={() => handleTestProvider(p.id)}
                            className="text-xs px-2.5 py-1 rounded-md border cursor-pointer"
                            style={{ background: "var(--org-surface-subtle)" }}
                          >
                            测试连通
                          </button>
                          {models.providers.length > 1 && (
                            <button
                              onClick={() => handleDeleteProvider(p.id)}
                              className="p-1.5 rounded-md cursor-pointer"
                              style={{ color: "var(--org-muted)" }}
                              title="删除 Provider"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3 text-xs">
                        <label className="space-y-1 min-w-0">
                          <span
                            className="block truncate whitespace-nowrap"
                            title="Base URL"
                            style={{ color: "var(--org-muted)" }}
                          >
                            Base URL
                          </span>
                          <input
                            value={p.base_url}
                            onChange={(e) =>
                              handleUpdateProvider(p.id, { base_url: e.target.value })
                            }
                            className="w-full px-2.5 py-1.5 rounded-md border font-mono text-xs outline-none focus:border-[var(--org-accent)]"
                            style={{ background: "var(--org-surface-subtle)" }}
                          />
                        </label>
                        <label className="space-y-1 min-w-0">
                          <span
                            className="block truncate whitespace-nowrap"
                            title="模型列表（用逗号分隔）"
                            style={{ color: "var(--org-muted)" }}
                          >
                            模型列表（用逗号分隔）
                          </span>
                          <input
                            value={p.models.join(", ")}
                            onChange={(e) =>
                              handleUpdateProvider(p.id, {
                                models: e.target.value
                                  .split(",")
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                              })
                            }
                            className="w-full px-2.5 py-1.5 rounded-md border font-mono text-xs outline-none focus:border-[var(--org-accent)]"
                            style={{ background: "var(--org-surface-subtle)" }}
                          />
                        </label>

                        {/* Direct API Key Input */}
                        <div className="space-y-1 min-w-0">
                          <span
                            className="flex items-center gap-1 truncate whitespace-nowrap"
                            title="API Key"
                            style={{ color: "var(--org-muted)" }}
                          >
                            <KeyRound className="w-3 h-3 shrink-0" />
                            <span className="truncate">API Key</span>
                          </span>
                          <div className="flex items-center gap-1.5">
                            <div className="relative flex-1 min-w-0">
                              <input
                                type={showKey ? "text" : "password"}
                                autoComplete="off"
                                value={draftKey}
                                onChange={(e) =>
                                  setKeyDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && draftKey.trim()) {
                                    e.preventDefault();
                                    handleSaveProviderKey(p.id);
                                  }
                                }}
                                placeholder={
                                  runtime?.key_source === "direct"
                                    ? `已保存 ${runtime.masked_key}（输入新 Key 覆盖）`
                                    : "粘贴 API Key（例如 sk-...）"
                                }
                                className="w-full pl-2.5 pr-8 py-1.5 rounded-md border font-mono text-xs outline-none focus:border-[var(--org-accent)]"
                                style={{ background: "var(--org-surface-subtle)" }}
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setShowKeyMap((prev) => ({ ...prev, [p.id]: !showKey }))
                                }
                                title={showKey ? "隐藏" : "显示"}
                                className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer opacity-60 hover:opacity-100"
                              >
                                {showKey ? (
                                  <EyeOff className="w-3.5 h-3.5" />
                                ) : (
                                  <Eye className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleSaveProviderKey(p.id)}
                              disabled={!draftKey.trim()}
                              className="px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer shrink-0 disabled:opacity-45"
                              style={{
                                background: "var(--org-accent)",
                                color: "var(--org-accent-fg)",
                              }}
                            >
                              保存
                            </button>
                            {runtime?.key_source === "direct" && (
                              <button
                                type="button"
                                onClick={() => handleClearProviderKey(p.id)}
                                className="px-2 py-1.5 rounded-md border text-xs cursor-pointer shrink-0"
                                style={{
                                  background: "var(--org-surface-subtle)",
                                  color: "var(--org-muted)",
                                }}
                              >
                                清除
                              </button>
                            )}
                          </div>
                        </div>

                        <label className="space-y-1 min-w-0">
                          <span
                            className="block truncate whitespace-nowrap"
                            title="API Key 环境变量名（可选备用）"
                            style={{ color: "var(--org-muted)" }}
                          >
                            API Key 环境变量名（可选备用）
                          </span>
                          <input
                            value={p.api_key_env}
                            onChange={(e) =>
                              handleUpdateProvider(p.id, { api_key_env: e.target.value })
                            }
                            placeholder="如 DEEPSEEK_API_KEY"
                            className="w-full px-2.5 py-1.5 rounded-md border font-mono text-xs outline-none focus:border-[var(--org-accent)]"
                            style={{ background: "var(--org-surface-subtle)" }}
                          />
                        </label>

                        {/* Context Length (tokens) */}
                        <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="flex items-center gap-2">
                            <span
                              className="whitespace-nowrap"
                              style={{ color: "var(--org-muted)" }}
                            >
                              上下文长度（tokens）
                            </span>
                            <input
                              type="number"
                              min={2048}
                              max={2000000}
                              step={1024}
                              value={p.context_length ?? 128000}
                              onChange={(e) => {
                                const parsed = parseInt(e.target.value, 10);
                                if (!Number.isNaN(parsed)) {
                                  handleUpdateProvider(p.id, {
                                    context_length: Math.max(2048, Math.min(2000000, parsed)),
                                  });
                                }
                              }}
                              className="w-28 px-2.5 py-1 rounded-md border font-mono text-xs outline-none focus:border-[var(--org-accent)]"
                              style={{ background: "var(--org-surface-subtle)" }}
                            />
                          </div>
                          <div className="flex items-center gap-1">
                            {(
                              [
                                [128000, "128K"],
                                [256000, "256K"],
                                [512000, "512K"],
                                [1000000, "1M"],
                              ] as const
                            ).map(([preset, label]) => {
                              const active = (p.context_length ?? 128000) === preset;
                              return (
                                <button
                                  key={preset}
                                  type="button"
                                  onClick={() =>
                                    handleUpdateProvider(p.id, { context_length: preset })
                                  }
                                  className="px-2 py-0.5 rounded-md border text-[11px] font-mono cursor-pointer transition-colors"
                                  style={{
                                    background: active
                                      ? "var(--org-accent-soft)"
                                      : "var(--org-surface-subtle)",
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
                      </div>

                      {testRes && (
                        <div
                          className="text-xs px-3 py-1.5 rounded-md"
                          style={{
                            background: "var(--org-surface-subtle)",
                            color: testRes.ok ? "var(--org-accent)" : "var(--org-muted)",
                          }}
                        >
                          {testRes.message}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            <div className="text-xs" style={{ color: "var(--org-muted)" }}>
              联网检索支持 DuckDuckGo，无需密钥。Tavily 和 Brave 暂未开放。
              {models.web_search.provider !== "duckduckgo" && (
                <button
                  className="ml-2 underline"
                  onClick={() => updateModels({
                    ...models, web_search: { ...models.web_search, provider: "duckduckgo" },
                  })}
                >
                  切换到 DuckDuckGo
                </button>
              )}
            </div>

            {/* Embedding */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">Embedding 向量检索</h2>
                <span className="text-xs" style={{ color: "var(--org-muted)" }}>
                  sqlite-vec: {vecAvailable ? "已启用" : "降级 FTS5"}
                </span>
              </div>
              <div
                className="rounded-xl border p-4 space-y-3"
                style={{ background: "var(--org-surface)" }}
              >
              <p className="text-xs" style={{ color: "var(--org-muted)" }}>
                更换模型时请保持向量维度一致。维度不同会保留原索引，查询仅使用关键词检索，新文档无法写入向量库。
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <label className="block space-y-1">
                  <span style={{ color: "var(--org-muted)" }}>后端类型</span>
                  <select
                    value={models.embedding.provider}
                    onChange={(e) =>
                      updateModels({
                        ...models,
                        embedding: {
                          ...models.embedding,
                          provider: e.target.value as typeof models.embedding.provider,
                        },
                      })
                    }
                    className="w-full px-2.5 py-1.5 rounded-md border"
                    style={{ background: "var(--org-surface-subtle)" }}
                  >
                    <option value="ollama">本机 Ollama（默认 bge-m3）</option>
                    <option value="openai-compatible">OpenAI-compatible Embedding API</option>
                    <option value="disabled">仅 FTS5 关键词检索</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span style={{ color: "var(--org-muted)" }}>模型名</span>
                  <input
                    value={models.embedding.model}
                    onChange={(e) =>
                      updateModels({
                        ...models,
                        embedding: { ...models.embedding, model: e.target.value },
                      })
                    }
                    className="w-full px-2.5 py-1.5 rounded-md border font-mono"
                    style={{ background: "var(--org-surface-subtle)" }}
                  />
                </label>
              </div>
              </div>
            </section>

            {/* Auto-Discover & Verify Local AI CLI Models */}
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold">本机 AI CLI</h2>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={discoveringCli}
                    onClick={() => handleDiscoverCliModels(false)}
                    className="inline-flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl border font-medium cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-50"
                    style={{ background: "var(--org-surface)" }}
                  >
                    <Search className="w-3.5 h-3.5" />
                    仅扫描
                  </button>
                  <button
                    type="button"
                    disabled={discoveringCli}
                    onClick={() => handleDiscoverCliModels(true)}
                    className="inline-flex items-center gap-1.5 text-xs px-3.5 py-2 rounded-xl font-medium cursor-pointer disabled:opacity-50"
                    style={{
                      background: "var(--org-accent)",
                      color: "var(--org-accent-fg)",
                    }}
                  >
                    {discoveringCli ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    {discoveringCli ? "正在扫描并调试..." : "自动扫描并实测注册"}
                  </button>
                </div>
              </div>

              {/* Optional custom CLI command probe input */}
              <div className="flex items-center gap-2">
                <input
                  value={customCliProbeInput}
                  onChange={(e) => setCustomCliProbeInput(e.target.value)}
                  placeholder="可选：补充探测本机其他 AI CLI 命令（逗号分隔，例如 kimi, deepseek, my-ai-cli）"
                  className="flex-1 px-3 py-2 rounded-xl border text-xs font-mono outline-none focus:border-[var(--org-accent)]"
                  style={{ background: "var(--org-surface)" }}
                />
              </div>

              {cliDiscoverNotice && (
                <div
                  className="text-xs px-3.5 py-2.5 rounded-xl border"
                  style={{
                    background: cliDiscoverNotice.ok
                      ? "var(--org-accent-soft)"
                      : "rgba(239, 68, 68, 0.08)",
                    borderColor: cliDiscoverNotice.ok ? "var(--org-accent-ring)" : "#FCA5A5",
                    color: cliDiscoverNotice.ok ? "var(--org-accent)" : "#DC2626",
                  }}
                >
                  {cliDiscoverNotice.text}
                </div>
              )}

              {registeredCliAgents.length === 0 ? (
                <div
                  className="rounded-xl border border-dashed px-4 py-6 text-center text-xs space-y-1"
                  style={{
                    background: "var(--org-surface-subtle)",
                    color: "var(--org-muted)",
                  }}
                >
                  <div className="font-medium" style={{ color: "var(--org-fg)" }}>
                    暂未注册任何本机 AI CLI 引擎
                  </div>
                  <div>
                    点击右上角「自动扫描并实测注册」，系统将自动发现电脑上可用的 AI CLI 工具并注册为模型。
                  </div>
                </div>
              ) : (
                <div
                  className="rounded-xl border divide-y overflow-hidden"
                  style={{ background: "var(--org-surface)" }}
                >
                  {registeredCliAgents.map((agent) => {
                    const isActiveCli =
                      !models.bindings.use_role_overrides &&
                      models.bindings.active_engine === "cli" &&
                      models.bindings.active_cli === agent.command;
                    const isVerifying = verifyingCliId === agent.id;

                    return (
                      <div
                        key={agent.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-sm font-medium flex flex-wrap items-center gap-2">
                            <span>{agent.name}</span>
                            <code
                              className="text-xs px-1.5 py-0.5 rounded font-mono"
                              style={{ background: "var(--org-surface-subtle)" }}
                            >
                              {agent.command}
                            </code>
                            <span
                              className="text-[11px] px-2 py-0.5 rounded-full font-medium inline-flex items-center gap-1"
                              style={{
                                background:
                                  agent.verified_ok === true
                                    ? "var(--org-accent-soft)"
                                    : agent.verified_ok === false
                                    ? "rgba(239, 68, 68, 0.1)"
                                    : "var(--org-surface-subtle)",
                                color:
                                  agent.verified_ok === true
                                    ? "var(--org-accent)"
                                    : agent.verified_ok === false
                                    ? "#DC2626"
                                    : "var(--org-muted)",
                              }}
                            >
                              {agent.verified_ok === true && <Check className="w-3 h-3" />}
                              {agent.verified_ok === true
                                ? "实测可用"
                                : agent.verified_ok === false
                                ? "调试失败"
                                : "已检测到"}
                            </span>
                          </div>
                          <div
                            className="text-[11px] font-mono truncate"
                            style={{ color: "var(--org-muted)" }}
                          >
                            {agent.path}
                            {agent.version ? ` · ${agent.version}` : ""}
                          </div>
                          {agent.verify_output && (
                            <div
                              className="text-[11px] break-all"
                              style={{
                                color:
                                  agent.verified_ok === false
                                    ? "#DC2626"
                                    : "var(--org-muted)",
                              }}
                            >
                              {agent.verify_output}
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={isVerifying}
                            onClick={() => handleVerifySingleCli(agent)}
                            className="inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg border cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-50"
                            style={{ background: "var(--org-surface-subtle)" }}
                          >
                            {isVerifying ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Play className="w-3.5 h-3.5" />
                            )}
                            调试验证
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              updateModels({
                                ...models,
                                bindings: {
                                  ...models.bindings,
                                  use_role_overrides: false,
                                  active_engine: "cli",
                                  active_cli: agent.command as CLICommand,
                                  preferred_cli: agent.command as CLICommand,
                                },
                              })
                            }
                            className="text-xs px-3 py-1.5 rounded-lg border cursor-pointer font-medium"
                            style={{
                              background: isActiveCli
                                ? "var(--org-accent)"
                                : "var(--org-surface-subtle)",
                              borderColor: isActiveCli
                                ? "var(--org-accent)"
                                : "var(--org-border)",
                              color: isActiveCli ? "var(--org-accent-fg)" : "var(--org-fg)",
                            }}
                          >
                            {isActiveCli ? "当前使用中" : "设为当前模型"}
                          </button>

                          <button
                            type="button"
                            onClick={() => handleRemoveRegisteredCli(agent)}
                            title="移除"
                            className="p-1.5 rounded-lg border cursor-pointer hover:border-red-300 hover:text-red-600"
                            style={{ color: "var(--org-muted)" }}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TERMINAL CONTROL (Dedicated Settings Tab) */}
        {section === "terminal" && (
          <div className="space-y-6">
            {/* Terminal Runtime & Default Storage CWD */}
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold">终端环境与默认目录</h2>

                <div className="flex items-center gap-2 shrink-0">
                  <span
                    className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-medium"
                    style={{
                      background: terminalBusy
                        ? "rgba(217, 119, 6, 0.12)"
                        : terminalConnected
                        ? "var(--org-accent-soft)"
                        : "var(--org-surface-subtle)",
                      color: terminalBusy
                        ? "#B45309"
                        : terminalConnected
                        ? "var(--org-accent)"
                        : "var(--org-muted)",
                    }}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${terminalBusy ? "animate-pulse" : ""}`}
                      style={{
                        backgroundColor: terminalBusy
                          ? "#D97706"
                          : terminalConnected
                          ? "var(--org-accent)"
                          : "var(--org-border-strong)",
                      }}
                    />
                    {terminalBusy
                      ? `运行中 · ${terminalProcess || "进程"}`
                      : terminalConnected
                      ? "单终端就绪"
                      : "未连接"}
                  </span>

                  <button
                    type="button"
                    onClick={() => revealRightDockPanel("terminal")}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)]"
                    style={{ background: "var(--org-surface)" }}
                  >
                    <TerminalIcon className="w-3.5 h-3.5" />
                    打开右侧终端
                  </button>
                </div>
              </div>

              <div
                className="rounded-xl border p-4"
                style={{ background: "var(--org-surface)" }}
              >
                <div
                  className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg border text-xs font-mono"
                  style={{ background: "var(--org-surface-subtle)", color: "var(--org-muted)" }}
                >
                  <span className="truncate">
                    {terminalDefaultCwd ||
                      general.data_root ||
                      general.courses_dir.replace(/\/courses\/?$/, "") ||
                      "~/.organon/data"}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleOpenRoot("data_root")}
                    title="打开目录"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-sans cursor-pointer hover:border-[var(--org-accent)]"
                    style={{ background: "var(--org-surface)", color: "var(--org-fg)" }}
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    打开目录
                  </button>
                </div>
              </div>
            </section>

            {/* Custom Terminal Shortcuts + AI Install & Debug Assist */}
            <section className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-semibold">终端快捷命令</h2>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={generatingShortcutsFromCli}
                    onClick={handleGenerateShortcutsFromCli}
                    className="inline-flex items-center gap-1.5 text-xs px-3 py-2 rounded-xl border font-medium cursor-pointer transition-colors hover:border-[var(--org-accent)] disabled:opacity-55"
                    style={{ background: "var(--org-surface)" }}
                  >
                    {generatingShortcutsFromCli ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" style={{ color: "var(--org-accent)" }} />
                    )}
                    {generatingShortcutsFromCli ? "AI 生成中..." : "AI 从已注册 CLI 生成"}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setAddingShortcut((v) => !v);
                      setShortcutError(null);
                      setShortcutNotice(null);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs px-3.5 py-2 rounded-xl font-medium cursor-pointer"
                    style={{
                      background: "var(--org-accent)",
                      color: "var(--org-accent-fg)",
                    }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    添加终端条目
                  </button>
                </div>
              </div>

              {shortcutNotice && (
                <div
                  className="text-xs px-3.5 py-2.5 rounded-xl border"
                  style={{
                    background: "var(--org-accent-soft)",
                    borderColor: "var(--org-accent-ring)",
                    color: "var(--org-accent)",
                  }}
                >
                  {shortcutNotice}
                </div>
              )}

              {shortcutError && (
                <div className="text-xs px-3.5 py-2.5 rounded-xl border border-red-300 text-red-600 bg-red-50/70">
                  {shortcutError}
                </div>
              )}

              {/* Add Shortcut Form */}
              {addingShortcut && (
                <div
                  className="rounded-xl border p-4 space-y-3"
                  style={{ background: "var(--org-surface)" }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">新增自定义终端快捷条目</span>
                    <button
                      type="button"
                      onClick={() => setAddingShortcut(false)}
                      className="cursor-pointer opacity-60 hover:opacity-100"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <label className="space-y-1">
                      <span style={{ color: "var(--org-muted)" }}>简写名称（显示在右侧终端顶栏）</span>
                      <input
                        autoFocus
                        value={newShortcutLabel}
                        onChange={(e) => setNewShortcutLabel(e.target.value)}
                        placeholder="如：codex / claude / deepseek / tui"
                        className="w-full px-3 py-2 rounded-lg border font-mono text-xs outline-none focus:border-[var(--org-accent)]"
                        style={{ background: "var(--org-surface-subtle)" }}
                      />
                    </label>
                    <label className="space-y-1">
                      <span style={{ color: "var(--org-muted)" }}>终端要执行的命令</span>
                      <input
                        value={newShortcutCommand}
                        onChange={(e) => setNewShortcutCommand(e.target.value)}
                        placeholder="如：codex 或 npx @openai/codex 或 python -m my_tui"
                        className="w-full px-3 py-2 rounded-lg border font-mono text-xs outline-none focus:border-[var(--org-accent)]"
                        style={{ background: "var(--org-surface-subtle)" }}
                      />
                    </label>
                  </div>

                  <label className="block space-y-1 text-xs">
                    <span style={{ color: "var(--org-muted)" }}>备注（可选）</span>
                    <input
                      value={newShortcutNotes}
                      onChange={(e) => setNewShortcutNotes(e.target.value)}
                      placeholder="例如：需要 Node 20+ 或 DeepSeek API Key"
                      className="w-full px-3 py-1.5 rounded-lg border text-xs outline-none focus:border-[var(--org-accent)]"
                      style={{ background: "var(--org-surface-subtle)" }}
                    />
                  </label>

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => handleCreateShortcut(false)}
                      className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer"
                      style={{ background: "var(--org-surface-subtle)" }}
                    >
                      仅添加
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCreateShortcut(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                      style={{
                        background: "var(--org-accent)",
                        color: "var(--org-accent-fg)",
                      }}
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      添加并让 AI 检测调试
                    </button>
                  </div>
                </div>
              )}

              {/* Configured Shortcuts List */}
              {terminalShortcuts.length === 0 ? (
                <div
                  className="rounded-xl border border-dashed px-4 py-6 text-center text-xs space-y-1"
                  style={{
                    background: "var(--org-surface-subtle)",
                    color: "var(--org-muted)",
                  }}
                >
                  <div className="font-medium" style={{ color: "var(--org-fg)" }}>
                    当前终端快捷条目为空
                  </div>
                  <div>
                    右侧终端顶栏将保持简洁无快捷按钮；可点击「AI 从已注册 CLI 生成」一键根据「模型」中的 CLI 生成，或点击「添加终端条目」手动添加。
                  </div>
                </div>
              ) : (
                <div
                  className="rounded-xl border divide-y overflow-hidden"
                  style={{ background: "var(--org-surface)" }}
                >
                  {terminalShortcuts.map((item) => {
                    const isEditing = editingShortcutId === item.id && editShortcutDraft !== null;
                    const isTesting = shortcutTestingId === item.id;
                    const isAssisting = shortcutAssistingId === item.id;
                    const plan = shortcutAssistPlans[item.id];

                    return (
                      <div key={item.id} className="p-4 space-y-3">
                        {isEditing ? (
                          <div className="space-y-2.5 text-xs">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              <input
                                value={editShortcutDraft.label}
                                onChange={(e) =>
                                  setEditShortcutDraft({
                                    ...editShortcutDraft,
                                    label: e.target.value,
                                  })
                                }
                                placeholder="简写名称"
                                className="px-2.5 py-1.5 rounded-lg border font-mono outline-none focus:border-[var(--org-accent)]"
                                style={{ background: "var(--org-surface-subtle)" }}
                              />
                              <input
                                value={editShortcutDraft.command}
                                onChange={(e) =>
                                  setEditShortcutDraft({
                                    ...editShortcutDraft,
                                    command: e.target.value,
                                  })
                                }
                                placeholder="终端命令"
                                className="px-2.5 py-1.5 rounded-lg border font-mono outline-none focus:border-[var(--org-accent)]"
                                style={{ background: "var(--org-surface-subtle)" }}
                              />
                            </div>
                            <input
                              value={editShortcutDraft.notes}
                              onChange={(e) =>
                                setEditShortcutDraft({
                                  ...editShortcutDraft,
                                  notes: e.target.value,
                                })
                              }
                              placeholder="备注（可选）"
                              className="w-full px-2.5 py-1.5 rounded-lg border outline-none focus:border-[var(--org-accent)]"
                              style={{ background: "var(--org-surface-subtle)" }}
                            />
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingShortcutId(null);
                                  setEditShortcutDraft(null);
                                }}
                                className="px-3 py-1 rounded-lg border cursor-pointer"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSaveEditShortcut(item.id)}
                                className="px-3 py-1 rounded-lg font-medium cursor-pointer"
                                style={{
                                  background: "var(--org-accent)",
                                  color: "var(--org-accent-fg)",
                                }}
                              >
                                保存
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-start justify-between gap-2.5">
                              <div className="min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className="px-2.5 py-0.5 rounded-lg border text-xs font-mono font-semibold"
                                    style={{ background: "var(--org-surface-subtle)" }}
                                  >
                                    {item.label}
                                  </span>
                                  <code
                                    className="text-xs font-mono break-all"
                                    style={{ color: "var(--org-fg)" }}
                                  >
                                    {item.command}
                                  </code>
                                  <span
                                    className="text-[11px] px-2 py-0.5 rounded-full font-medium"
                                    style={{
                                      background:
                                        item.last_test_ok === true
                                          ? "var(--org-accent-soft)"
                                          : item.last_test_ok === false
                                          ? "rgba(239, 68, 68, 0.1)"
                                          : "var(--org-surface-subtle)",
                                      color:
                                        item.last_test_ok === true
                                          ? "var(--org-accent)"
                                          : item.last_test_ok === false
                                          ? "#DC2626"
                                          : "var(--org-muted)",
                                    }}
                                  >
                                    {item.last_test_ok === true
                                      ? "测试通过"
                                      : item.last_test_ok === false
                                      ? "需安装/调试"
                                      : "未测试"}
                                  </span>
                                </div>
                                {item.notes && (
                                  <div className="text-xs" style={{ color: "var(--org-muted)" }}>
                                    {item.notes}
                                  </div>
                                )}
                                {item.last_test_output && (
                                  <div
                                    className="text-[11px] font-mono break-all"
                                    style={{ color: "var(--org-muted)" }}
                                  >
                                    {item.last_test_output}
                                  </div>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={isTesting}
                                  onClick={() => handleTestShortcut(item)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-50"
                                  style={{ background: "var(--org-surface-subtle)" }}
                                >
                                  {isTesting ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Play className="w-3.5 h-3.5" />
                                  )}
                                  测试
                                </button>

                                <button
                                  type="button"
                                  disabled={isAssisting}
                                  onClick={() => handleAiAssistShortcut(item)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)] disabled:opacity-50"
                                  style={{
                                    background: "var(--org-accent-soft)",
                                    borderColor: "var(--org-accent-ring)",
                                    color: "var(--org-accent)",
                                  }}
                                >
                                  {isAssisting ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Wrench className="w-3.5 h-3.5" />
                                  )}
                                  AI 安装与调试
                                </button>

                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingShortcutId(item.id);
                                    setEditShortcutDraft({
                                      label: item.label,
                                      command: item.command,
                                      notes: item.notes,
                                    });
                                  }}
                                  title="编辑"
                                  className="p-1.5 rounded-lg border cursor-pointer hover:border-[var(--org-accent)]"
                                  style={{ color: "var(--org-muted)" }}
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handleDeleteShortcut(item)}
                                  title="删除"
                                  className="p-1.5 rounded-lg border cursor-pointer hover:border-red-300 hover:text-red-600"
                                  style={{ color: "var(--org-muted)" }}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            {/* AI Install & Debug Assist Card */}
                            {plan && (
                              <div
                                className="rounded-xl border p-3.5 space-y-2.5 text-xs"
                                style={{ background: "var(--org-surface-subtle)" }}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="space-y-1">
                                    <div
                                      className="font-semibold flex items-center gap-1.5"
                                      style={{ color: "var(--org-accent)" }}
                                    >
                                      <Sparkles className="w-3.5 h-3.5" />
                                      {plan.used_ai ? "AI 诊断与安装调试方案" : "本地安装与调试建议"}
                                    </div>
                                    <p className="leading-relaxed">{plan.summary}</p>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setShortcutAssistPlans((prev) => {
                                        const copy = { ...prev };
                                        delete copy[item.id];
                                        return copy;
                                      })
                                    }
                                    className="cursor-pointer opacity-60 hover:opacity-100"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>

                                {plan.install_commands.length > 0 && (
                                  <pre
                                    className="p-2.5 rounded-lg border font-mono text-[11px] overflow-x-auto m-0"
                                    style={{ background: "var(--org-surface)" }}
                                  >
                                    {plan.install_commands.join("\n")}
                                  </pre>
                                )}

                                {plan.notes && (
                                  <p className="text-[11px]" style={{ color: "var(--org-muted)" }}>
                                    {plan.notes}
                                  </p>
                                )}

                                <div className="flex flex-wrap items-center gap-2">
                                  {plan.script && (
                                    <button
                                      type="button"
                                      onClick={() => handleRunAssistInTerminal(plan.script)}
                                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                                      style={{
                                        background: "var(--org-accent)",
                                        color: "var(--org-accent-fg)",
                                      }}
                                    >
                                      <TerminalIcon className="w-3.5 h-3.5" />
                                      在右侧终端执行安装与调试
                                    </button>
                                  )}

                                  {plan.recommended_command &&
                                    plan.recommended_command !== item.command && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleAdoptRecommendedCommand(
                                            item.id,
                                            plan.recommended_command
                                          )
                                        }
                                        className="px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)]"
                                        style={{ background: "var(--org-surface)" }}
                                      >
                                        采纳推荐命令：{plan.recommended_command}
                                      </button>
                                    )}

                                  <button
                                    type="button"
                                    disabled={isTesting}
                                    onClick={() => handleTestShortcut(item)}
                                    className="px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer hover:border-[var(--org-accent)]"
                                    style={{ background: "var(--org-surface)" }}
                                  >
                                    安装后重新检测
                                  </button>
                                </div>

                                <div className="flex items-center gap-2 pt-1 border-t">
                                  <input
                                    value={shortcutFeedbackById[item.id] ?? ""}
                                    onChange={(e) =>
                                      setShortcutFeedbackById((prev) => ({
                                        ...prev,
                                        [item.id]: e.target.value,
                                      }))
                                    }
                                    placeholder="安装或运行仍有报错？把终端报错粘贴在这里，让 AI 继续排查..."
                                    className="flex-1 px-2.5 py-1.5 rounded-lg border text-xs outline-none focus:border-[var(--org-accent)]"
                                    style={{ background: "var(--org-surface)" }}
                                  />
                                  <button
                                    type="button"
                                    disabled={isAssisting}
                                    onClick={() => handleAiAssistShortcut(item)}
                                    className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer shrink-0 hover:border-[var(--org-accent)]"
                                    style={{ background: "var(--org-surface)" }}
                                  >
                                    AI 继续调试
                                  </button>
                                </div>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ABOUT */}
        {section === "about" && (
          <div
            className="rounded-xl border p-6 space-y-5"
            style={{ background: "var(--org-surface)" }}
          >
            {/* Brand Header: Icon + Name + Version + Reserved Update Button */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <img
                  src="/organon-icon.svg"
                  alt="Organon"
                  className="w-11 h-11 rounded-xl shrink-0"
                />
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-bold tracking-tight">Organon</h2>
                    <span
                      className="text-xs font-mono px-2.5 py-0.5 rounded-full font-medium"
                      style={{ background: "var(--org-accent-soft)", color: "var(--org-accent)" }}
                    >
                      v{about?.version ?? "0.1"}
                    </span>
                  </div>
                  <div className="text-xs mt-0.5" style={{ color: "var(--org-muted)" }}>
                    开源协议：{about?.license ?? "MIT License"}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  setUpdateCheckMsg(
                    `当前版本 v${about?.version ?? "0.1"} 已是最新（在线自动更新通道预留，后续版本开放）。`
                  )
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer hover:border-[var(--org-accent)] transition-colors"
                style={{ background: "var(--org-surface-subtle)", color: "var(--org-fg)" }}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                检查更新
              </button>
            </div>

            {updateCheckMsg && (
              <div
                className="text-xs px-3.5 py-2 rounded-lg border"
                style={{
                  background: "var(--org-accent-soft)",
                  borderColor: "var(--org-accent-ring)",
                  color: "var(--org-accent)",
                }}
              >
                {updateCheckMsg}
              </div>
            )}

            {/* Concise Introduction */}
            <p className="text-sm leading-relaxed" style={{ color: "var(--org-muted)" }}>
              {about?.description ??
                "面向硬核自学的本地优先、按需式交互学习工作台，融合全局知识库混合检索、双引擎 AI 协作、块级流式讲义与真实终端联动。"}
            </p>

            {/* Consolidated Dependency Versions */}
            <div className="space-y-2">
              <div className="text-xs font-semibold" style={{ color: "var(--org-muted)" }}>
                核心依赖库版本
              </div>
              <div
                className="rounded-xl border p-3.5 grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 text-xs font-mono"
                style={{ background: "var(--org-surface-subtle)" }}
              >
                {Object.entries({
                  ...(about?.dependencies ?? { Python: about?.python_version ?? "-" }),
                  React: "19.0",
                  Vite: "6.4",
                  "Tailwind CSS": "4.0",
                  "xterm.js": "5.5",
                  KaTeX: "0.16",
                  Shiki: "3.2",
                }).map(([name, ver]) => (
                  <div key={name} className="flex items-center justify-between gap-2 min-w-0">
                    <span className="truncate" style={{ color: "var(--org-muted)" }}>
                      {name}
                    </span>
                    <span className="shrink-0 font-medium">{ver}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* License Statement */}
            <div
              className="text-xs pt-3 border-t flex items-center justify-between gap-2"
              style={{ color: "var(--org-muted)" }}
            >
              <span>本软件基于 {about?.license ?? "MIT License"} 开源协议发布。</span>
            </div>
          </div>
        )}
          </div>
        </div>
      </div>
    </div>
  );
}

function NumericSettingRow({
  label,
  description,
  value,
  min,
  max,
  unit,
  onChange,
}: {
  label: string;
  description?: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  onChange: (next: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = (raw: string) => {
    const digits = raw.replace(/[^0-9]/g, "");
    if (!digits) {
      setDraft(String(value));
      return;
    }
    const parsed = Number.parseInt(digits, 10);
    const clamped = Math.max(min, Math.min(max, parsed));
    setDraft(String(clamped));
    if (clamped !== value) {
      onChange(clamped);
    }
  };

  return (
    <div className="flex items-center justify-between gap-6 px-4 py-3.5">
      <div className="min-w-0">
        <div className="text-sm font-medium">{label}</div>
        {description && (
          <div className="text-xs mt-0.5" style={{ color: "var(--org-muted)" }}>
            {description}
          </div>
        )}
      </div>

      <div className="flex items-center gap-3 shrink-0">
        <input
          type="range"
          min={min}
          max={max}
          step={1}
          value={value}
          onChange={(e) => onChange(Number.parseInt(e.target.value, 10))}
          className="w-28 accent-[var(--org-accent)] cursor-pointer"
        />
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            inputMode="numeric"
            value={draft}
            onChange={(e) => {
              const onlyDigits = e.target.value.replace(/[^0-9]/g, "");
              setDraft(onlyDigits);
              if (onlyDigits) {
                const parsed = Number.parseInt(onlyDigits, 10);
                if (parsed >= min && parsed <= max) {
                  onChange(parsed);
                }
              }
            }}
            onBlur={() => commit(draft)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                commit(draft);
                (e.target as HTMLInputElement).blur();
              }
            }}
            className="w-16 px-2.5 py-1.5 rounded-lg border text-sm text-center font-mono outline-none focus:border-[var(--org-accent)]"
            style={{ background: "var(--org-surface)" }}
          />
          <span className="text-xs w-5" style={{ color: "var(--org-muted)" }}>
            {unit}
          </span>
        </div>
      </div>
    </div>
  );
}

function SeedColorRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  const [draft, setDraft] = useState(value.toUpperCase());

  useEffect(() => {
    setDraft(value.toUpperCase());
  }, [value]);

  return (
    <div className="flex items-center justify-between px-4 py-3">
      <span className="text-sm">{label}</span>
      <div
        className="inline-flex items-center gap-2 pl-2 pr-3 py-1 rounded-full border"
        style={{ background: "var(--org-surface-subtle)" }}
      >
        <label className="relative w-4 h-4 rounded cursor-pointer overflow-hidden border">
          <span
            className="block w-full h-full"
            style={{ backgroundColor: value }}
          />
          <input
            type="color"
            value={isValidHex(value) ? value : "#2F6FEB"}
            onChange={(e) => onChange(e.target.value)}
            className="opacity-0 absolute inset-0 cursor-pointer"
          />
        </label>
        <input
          value={draft}
          onChange={(e) => {
            const v = e.target.value;
            setDraft(v);
            if (isValidHex(v)) onChange(v);
          }}
          className="w-[74px] bg-transparent font-mono text-xs outline-none uppercase"
        />
      </div>
    </div>
  );
}
