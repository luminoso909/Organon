"""Pydantic schemas and defaults for Organon settings, providers, and about metadata."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from organon.config import get_default_deepseek_model


class GeneralSettings(BaseModel):
    data_root: str = ""
    courses_dir: str = ""
    kb_dir: str = ""
    library_dir: str = ""
    questions_dir: str = ""
    notes_dir: str = ""
    private_dir: str = ""
    archives_dir: str = ""
    onboarding_completed: bool = False


class RAGSettings(BaseModel):
    top_k: int = Field(default=8, ge=1, le=30)
    chapter_top_k: int = Field(default=8, ge=1, le=30)
    question_top_k: int = Field(default=8, ge=1, le=30)
    chat_top_k: int = Field(default=6, ge=1, le=20)
    auto_refresh_before_generation: bool = True
    enable_doc_diversity: bool = True
    mineru_enabled: bool = False
    mineru_command: str = "mineru"


class ProfileSettings(BaseModel):
    display_name: str = ""
    email: str = ""
    avatar_filename: str = ""


class ThemeSeedColors(BaseModel):
    background: str
    foreground: str
    accent: str


class AppearanceSettings(BaseModel):
    mode: Literal["light", "dark", "system"] = "light"
    preset_id: str = "default"
    light: ThemeSeedColors = Field(
        default_factory=lambda: ThemeSeedColors(
            background="#FAFAFB",
            foreground="#1F2328",
            accent="#2F6FEB",
        )
    )
    dark: ThemeSeedColors = Field(
        default_factory=lambda: ThemeSeedColors(
            background="#111317",
            foreground="#E6EDF3",
            accent="#58A6FF",
        )
    )
    markdown_tinted: bool = True
    ui_scale: int = Field(default=100, ge=85, le=135)
    content_width_pct: int = Field(default=50, ge=50, le=100)
    font_size_ui: int = Field(default=14, ge=12, le=20)
    font_size_reading: int = Field(default=16, ge=13, le=24)
    font_size_terminal: int = Field(default=14, ge=11, le=22)
    font_theme: Literal["modern-sans", "editorial-serif", "academic-mix", "mono-focus"] = (
        "modern-sans"
    )
    code_theme_light: str = "github-light"
    code_theme_dark: str = "github-dark"
    empty_tagline: str = "今天想学点什么？"
    desktop_pet_enabled: bool = False  # Reserved extension slot


class APIProviderConfig(BaseModel):
    id: str
    name: str
    kind: Literal["openai-compatible", "anthropic", "ollama"] = "openai-compatible"
    base_url: str
    api_key_env: str = ""
    api_key: str = Field(default="", exclude=True)
    models: list[str] = Field(default_factory=list)
    context_length: int = Field(default=128000, ge=2048, le=2000000)
    enabled: bool = True


class EmbeddingConfig(BaseModel):
    provider: Literal["ollama", "openai-compatible", "disabled"] = "ollama"
    base_url: str = "http://127.0.0.1:11434"
    model: str = "bge-m3"
    api_key_env: str = ""


CLICommand = str
CLIExecutionMode = Literal["headless", "terminal"]
EngineKind = Literal["api", "cli"]


class RegisteredCLIAgent(BaseModel):
    id: str
    name: str
    command: str
    path: str = ""
    version: str = ""
    invocation_style: str = "generic_prompt"
    prompt_args: list[str] = Field(default_factory=list)
    verified: bool = False
    verified_ok: bool | None = None
    verify_output: str = ""
    auto_discovered: bool = True


class TaskModelBindings(BaseModel):
    # 1. Main Model (chapter / outline / question generation)
    active_engine: EngineKind = "api"
    active_provider_id: str = "deepseek"
    active_model: str = Field(default_factory=get_default_deepseek_model)
    active_cli: str = "agy"
    cli_execution_mode: CLIExecutionMode = "headless"

    # 2. Chat Model (companion chat & quick replies)
    chat_override_api: bool = False
    chat_provider_id: str = "deepseek"
    chat_model: str = Field(default_factory=get_default_deepseek_model)

    # 3. Practice Model (Feynman questioning & exercise grading / evaluation)
    practice_override_api: bool = False
    practice_provider_id: str = "deepseek"
    practice_model: str = Field(default_factory=get_default_deepseek_model)

    # 4. Desktop Pet Model (reserved slot, not wired yet)
    pet_enabled: bool = False
    pet_provider_id: str = "deepseek"
    pet_model: str = Field(default_factory=get_default_deepseek_model)

    # Legacy per-role fields kept for backward compatibility
    use_role_overrides: bool = False
    outline_provider_id: str = "deepseek"
    outline_model: str = Field(default_factory=get_default_deepseek_model)
    chapter_provider_id: str = "deepseek"
    chapter_model: str = Field(default_factory=get_default_deepseek_model)
    prefer_cli_for_heavy_tasks: bool = False
    preferred_cli: str = "agy"


class WebSearchConfig(BaseModel):
    enabled: bool = False
    provider: Literal["duckduckgo", "tavily", "brave"] = "duckduckgo"
    api_key_env: str = ""


class TerminalShortcut(BaseModel):
    id: str
    label: str
    command: str
    notes: str = ""
    verified: bool = False
    last_test_ok: bool | None = None
    last_test_output: str = ""


class ModelsSettings(BaseModel):
    providers: list[APIProviderConfig] = Field(
        default_factory=lambda: [
            APIProviderConfig(
                id="deepseek",
                name="DeepSeek",
                kind="openai-compatible",
                base_url="https://api.deepseek.com",
                api_key_env="DEEPSEEK_API_KEY",
                models=[get_default_deepseek_model(), "deepseek-reasoner"],
                enabled=True,
            ),
            APIProviderConfig(
                id="openai",
                name="OpenAI Compatible",
                kind="openai-compatible",
                base_url="https://api.openai.com/v1",
                api_key_env="OPENAI_API_KEY",
                models=["gpt-4.1", "gpt-4.1-mini"],
                enabled=False,
            ),
        ]
    )
    embedding: EmbeddingConfig = Field(default_factory=EmbeddingConfig)
    bindings: TaskModelBindings = Field(default_factory=TaskModelBindings)
    web_search: WebSearchConfig = Field(default_factory=WebSearchConfig)
    registered_cli_agents: list[RegisteredCLIAgent] = Field(default_factory=list)
    terminal_shortcuts: list[TerminalShortcut] = Field(default_factory=list)


class AppSettings(BaseModel):
    general: GeneralSettings = Field(default_factory=GeneralSettings)
    profile: ProfileSettings = Field(default_factory=ProfileSettings)
    appearance: AppearanceSettings = Field(default_factory=AppearanceSettings)
    models: ModelsSettings = Field(default_factory=ModelsSettings)
    rag: RAGSettings = Field(default_factory=RAGSettings)


class CLIStatusItem(BaseModel):
    name: str
    command: str
    available: bool
    path: str | None = None


class ProviderRuntimeStatus(BaseModel):
    id: str
    api_key_env: str
    api_key_configured: bool
    key_source: Literal["direct", "env", "none"] = "none"
    masked_key: str = ""


class ProviderApiKeyRequest(BaseModel):
    api_key: str = ""


class SettingsResponse(BaseModel):
    settings: AppSettings
    cli_agents: list[CLIStatusItem]
    provider_status: list[ProviderRuntimeStatus]
    vec_available: bool
    mineru_available: bool = False
    legacy_data_dir: str | None = None
    requires_restart: bool = False


class SettingsPatchRequest(BaseModel):
    general: GeneralSettings | None = None
    profile: ProfileSettings | None = None
    appearance: AppearanceSettings | None = None
    models: ModelsSettings | None = None
    rag: RAGSettings | None = None


class AboutResponse(BaseModel):
    name: str = "Organon"
    version: str
    description: str
    license: str = "MIT License"
    python_version: str
    vec_available: bool
    dependencies: dict[str, str] = Field(default_factory=dict)
    update_channel: str = "local-git"
