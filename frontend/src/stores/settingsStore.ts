import { create } from "zustand";
import { apiFetch } from "@/api/client";
import { applyThemeToDocument, THEME_PRESETS } from "@/lib/themeEngine";
import type {
  AboutResponse,
  AppearanceSettings,
  AppSettings,
  CLIStatusItem,
  GeneralSettings,
  ModelsSettings,
  ProfileSettings,
  ProviderRuntimeStatus,
  RAGSettings,
  SettingsResponse,
} from "@/types/api";

const DEFAULT_GENERAL: GeneralSettings = {
  data_root: "~/.organon/data",
  courses_dir: "~/.organon/data/courses",
  kb_dir: "~/.organon/data/kb",
  library_dir: "~/.organon/data/library",
  questions_dir: "~/.organon/data/questions",
  notes_dir: "~/.organon/data/notes",
  private_dir: "~/.organon/data/private",
  archives_dir: "~/.organon/data/archives",
  onboarding_completed: true,
};

const DEFAULT_RAG: RAGSettings = {
  top_k: 8,
  chapter_top_k: 8,
  question_top_k: 8,
  chat_top_k: 6,
  auto_refresh_before_generation: true,
  enable_doc_diversity: true,
  mineru_enabled: false,
  mineru_command: "mineru",
};

const DEFAULT_PROFILE: ProfileSettings = {
  display_name: "",
  email: "",
  avatar_filename: "",
};

const DEFAULT_APPEARANCE: AppearanceSettings = {
  mode: "light",
  preset_id: "default",
  light: { ...THEME_PRESETS[0].light },
  dark: { ...THEME_PRESETS[0].dark },
  markdown_tinted: true,
  ui_scale: 100,
  content_width_pct: 50,
  font_size_ui: 14,
  font_size_reading: 16,
  font_size_terminal: 14,
  font_theme: "modern-sans",
  code_theme_light: "github-light",
  code_theme_dark: "github-dark",
  desktop_pet_enabled: false,
};

const DEFAULT_MODELS: ModelsSettings = {
  providers: [
    {
      id: "deepseek",
      name: "DeepSeek",
      kind: "openai-compatible",
      base_url: "https://api.deepseek.com",
      api_key_env: "DEEPSEEK_API_KEY",
      models: ["deepseek-chat", "deepseek-reasoner"],
      context_length: 128000,
      enabled: true,
    },
  ],
  embedding: {
    provider: "ollama",
    base_url: "http://127.0.0.1:11434",
    model: "bge-m3",
    api_key_env: "",
  },
  bindings: {
    active_engine: "api",
    active_provider_id: "deepseek",
    active_model: "deepseek-chat",
    active_cli: "agy",
    cli_execution_mode: "headless",
    use_role_overrides: false,
    chat_override_api: false,
    chat_provider_id: "deepseek",
    chat_model: "deepseek-chat",
    practice_override_api: false,
    practice_provider_id: "deepseek",
    practice_model: "deepseek-chat",
    pet_enabled: false,
    pet_provider_id: "deepseek",
    pet_model: "deepseek-chat",
    outline_provider_id: "deepseek",
    outline_model: "deepseek-chat",
    chapter_provider_id: "deepseek",
    chapter_model: "deepseek-chat",
    prefer_cli_for_heavy_tasks: false,
    preferred_cli: "agy",
  },
  web_search: {
    enabled: false,
    provider: "duckduckgo",
    api_key_env: "",
  },
  registered_cli_agents: [],
  terminal_shortcuts: [],
};

interface SettingsState {
  loaded: boolean;
  loadError: string | null;
  effectiveMode: "light" | "dark";
  settings: AppSettings;
  cliAgents: CLIStatusItem[];
  providerStatus: ProviderRuntimeStatus[];
  vecAvailable: boolean;
  mineruAvailable: boolean;
  legacyDataDir: string | null;
  requiresRestart: boolean;
  about: AboutResponse | null;
  saving: boolean;
  loadSettings: () => Promise<void>;
  loadAbout: () => Promise<void>;
  updateGeneral: (general: GeneralSettings) => Promise<SettingsResponse>;
  updateProfile: (profile: ProfileSettings) => Promise<void>;
  uploadAvatar: (file: File) => Promise<void>;
  deleteAvatar: () => Promise<void>;
  updateAppearance: (patch: Partial<AppearanceSettings>) => Promise<void>;
  applyPreset: (presetId: string) => Promise<void>;
  resetCurrentModeColors: () => Promise<void>;
  updateModels: (models: ModelsSettings) => Promise<void>;
  updateRag: (rag: RAGSettings) => Promise<void>;
  setProviderApiKey: (providerId: string, apiKey: string) => Promise<void>;
  testProvider: (providerId: string) => Promise<{ ok: boolean; message: string }>;
  applySettingsResponse: (resp: SettingsResponse) => void;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

export const useSettingsStore = create<SettingsState>((set, get) => ({
  loaded: false,
  loadError: null,
  effectiveMode: "light",
  settings: {
    general: DEFAULT_GENERAL,
    profile: DEFAULT_PROFILE,
    appearance: DEFAULT_APPEARANCE,
    models: DEFAULT_MODELS,
    rag: DEFAULT_RAG,
  },
  cliAgents: [],
  providerStatus: [],
  vecAvailable: false,
  mineruAvailable: false,
  legacyDataDir: null,
  requiresRestart: false,
  about: null,
  saving: false,

  loadSettings: async () => {
    set({ loadError: null });
    try {
      const resp = await apiFetch<SettingsResponse>("/api/settings");
      const eff = applyThemeToDocument(resp.settings.appearance);
      set({
        loaded: true,
        effectiveMode: eff,
        settings: { ...resp.settings, rag: resp.settings.rag ?? DEFAULT_RAG },
        cliAgents: resp.cli_agents,
        providerStatus: resp.provider_status,
        vecAvailable: resp.vec_available,
        mineruAvailable: Boolean(resp.mineru_available),
        legacyDataDir: resp.legacy_data_dir ?? null,
        requiresRestart: Boolean(resp.requires_restart),
      });
    } catch (err) {
      set({ loaded: false, loadError: String(err) });
    }
  },

  loadAbout: async () => {
    try {
      const about = await apiFetch<AboutResponse>("/api/about");
      set({ about });
    } catch {
      // ignore if backend not reachable
    }
  },

  updateGeneral: async (general) => {
    set({ saving: true });
    try {
      const resp = await apiFetch<SettingsResponse>("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ general }),
      });
      set({
        settings: { ...resp.settings, rag: resp.settings.rag ?? DEFAULT_RAG },
        cliAgents: resp.cli_agents,
        providerStatus: resp.provider_status,
        vecAvailable: resp.vec_available,
        mineruAvailable: Boolean(resp.mineru_available),
        legacyDataDir: resp.legacy_data_dir ?? null,
        requiresRestart: Boolean(resp.requires_restart),
      });
      return resp;
    } finally {
      set({ saving: false });
    }
  },

  updateRag: async (rag) => {
    set((s) => ({ saving: true, settings: { ...s.settings, rag } }));
    try {
      const resp = await apiFetch<SettingsResponse>("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ rag }),
      });
      set({
        settings: { ...resp.settings, rag: resp.settings.rag ?? DEFAULT_RAG },
        cliAgents: resp.cli_agents,
        providerStatus: resp.provider_status,
        vecAvailable: resp.vec_available,
        mineruAvailable: Boolean(resp.mineru_available),
      });
    } finally {
      set({ saving: false });
    }
  },

  updateProfile: async (profile) => {
    set((s) => ({ saving: true, settings: { ...s.settings, profile } }));
    try {
      const resp = await apiFetch<SettingsResponse>("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ profile }),
      });
      set({
        settings: resp.settings,
        cliAgents: resp.cli_agents,
        providerStatus: resp.provider_status,
        vecAvailable: resp.vec_available,
      });
    } finally {
      set({ saving: false });
    }
  },

  uploadAvatar: async (file) => {
    set({ saving: true });
    try {
      const form = new FormData();
      form.append("file", file);
      const resp = await apiFetch<SettingsResponse>("/api/settings/profile/avatar", {
        method: "POST",
        body: form,
      });
      set({
        settings: resp.settings,
        cliAgents: resp.cli_agents,
        providerStatus: resp.provider_status,
        vecAvailable: resp.vec_available,
      });
    } finally {
      set({ saving: false });
    }
  },

  deleteAvatar: async () => {
    set({ saving: true });
    try {
      const resp = await apiFetch<SettingsResponse>("/api/settings/profile/avatar", {
        method: "DELETE",
      });
      set({
        settings: resp.settings,
        cliAgents: resp.cli_agents,
        providerStatus: resp.provider_status,
        vecAvailable: resp.vec_available,
      });
    } finally {
      set({ saving: false });
    }
  },

  updateAppearance: async (patch) => {
    const nextAppearance: AppearanceSettings = {
      ...get().settings.appearance,
      ...patch,
    };
    const eff = applyThemeToDocument(nextAppearance);
    set((s) => ({
      effectiveMode: eff,
      settings: { ...s.settings, appearance: nextAppearance },
    }));

    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      set({ saving: true });
      try {
        await apiFetch<SettingsResponse>("/api/settings", {
          method: "PATCH",
          body: JSON.stringify({ appearance: nextAppearance }),
        });
      } finally {
        set({ saving: false });
      }
    }, 180);
  },

  applyPreset: async (presetId) => {
    const preset = THEME_PRESETS.find((p) => p.id === presetId) ?? THEME_PRESETS[0];
    await get().updateAppearance({
      preset_id: preset.id,
      light: { ...preset.light },
      dark: { ...preset.dark },
    });
  },

  resetCurrentModeColors: async () => {
    const { appearance } = get().settings;
    const preset = THEME_PRESETS.find((p) => p.id === appearance.preset_id) ?? THEME_PRESETS[0];
    const eff = get().effectiveMode;
    if (eff === "dark") {
      await get().updateAppearance({ dark: { ...preset.dark } });
    } else {
      await get().updateAppearance({ light: { ...preset.light } });
    }
  },

  updateModels: async (models) => {
    set((s) => ({ saving: true, settings: { ...s.settings, models } }));
    try {
      const resp = await apiFetch<SettingsResponse>("/api/settings", {
        method: "PATCH",
        body: JSON.stringify({ models }),
      });
      set({
        settings: resp.settings,
        cliAgents: resp.cli_agents,
        providerStatus: resp.provider_status,
        vecAvailable: resp.vec_available,
      });
    } finally {
      set({ saving: false });
    }
  },

  setProviderApiKey: async (providerId, apiKey) => {
    set({ saving: true });
    try {
      const resp = await apiFetch<SettingsResponse>(
        `/api/settings/providers/${encodeURIComponent(providerId)}/api-key`,
        {
          method: "PUT",
          body: JSON.stringify({ api_key: apiKey }),
        }
      );
      set({
        settings: resp.settings,
        cliAgents: resp.cli_agents,
        providerStatus: resp.provider_status,
        vecAvailable: resp.vec_available,
      });
    } finally {
      set({ saving: false });
    }
  },

  testProvider: async (providerId) => {
    return apiFetch<{ ok: boolean; message: string }>(
      `/api/settings/test-provider/${encodeURIComponent(providerId)}`,
      { method: "POST" }
    );
  },

  applySettingsResponse: (resp) => {
    const eff = applyThemeToDocument(resp.settings.appearance);
    set({
      loaded: true,
      effectiveMode: eff,
      settings: resp.settings,
      cliAgents: resp.cli_agents,
      providerStatus: resp.provider_status,
      vecAvailable: resp.vec_available,
    });
  },
}));
