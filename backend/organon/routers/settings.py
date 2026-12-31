"""Settings, environment diagnostics, and About endpoints."""

from __future__ import annotations

import asyncio
import importlib.metadata
import json
import os
import platform
import shlex
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Annotated, Any, Literal

import httpx
from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from organon import __version__
from organon.config import get_env_secret
from organon.db.connection import Database
from organon.models.settings import (
    AboutResponse,
    APIProviderConfig,
    AppSettings,
    CLIStatusItem,
    GeneralSettings,
    ProfileSettings,
    ProviderApiKeyRequest,
    ProviderRuntimeStatus,
    RegisteredCLIAgent,
    SettingsPatchRequest,
    SettingsResponse,
)
from organon.providers.llm import (
    LLMMessage,
    NativeCLIAgentProvider,
    extract_json_payload,
    resolve_llm_provider,
)
from organon.storage.course_fs import atomic_write_text

router = APIRouter(prefix="/api", tags=["settings"])

SETTINGS_KEY = "app_settings_v1"
SECRETS_FILENAME = "provider_secrets.json"
MAX_AVATAR_BYTES = 1 * 1024 * 1024  # 1 MB
ALLOWED_AVATAR_EXTS: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
}

CLI_CANDIDATES: tuple[tuple[str, str], ...] = (
    ("Claude Code", "claude"),
    ("Codex CLI", "codex"),
    ("Antigravity CLI", "agy"),
)

# Comprehensive catalog of AI CLI tools automatically discovered on any fresh machine
AI_CLI_DISCOVERY_CATALOG: tuple[dict[str, Any], ...] = (
    {
        "id": "agy",
        "name": "Antigravity CLI",
        "command": "agy",
        "style": "agy",
        "prompt_args": ["-p", "{prompt}", "--output-format", "text"],
    },
    {
        "id": "claude",
        "name": "Claude Code",
        "command": "claude",
        "style": "claude",
        "prompt_args": ["-p", "--output-format", "text"],
    },
    {
        "id": "codex",
        "name": "Codex CLI",
        "command": "codex",
        "style": "codex",
        "prompt_args": ["exec", "-"],
    },
    {
        "id": "gemini",
        "name": "Gemini CLI",
        "command": "gemini",
        "style": "gemini",
        "prompt_args": ["-p", "{prompt}"],
    },
    {
        "id": "opencode",
        "name": "OpenCode CLI",
        "command": "opencode",
        "style": "opencode",
        "prompt_args": ["run", "{prompt}"],
    },
    {
        "id": "qwen",
        "name": "Qwen Code CLI",
        "command": "qwen",
        "style": "qwen",
        "prompt_args": ["-p", "{prompt}"],
    },
    {
        "id": "aider",
        "name": "Aider CLI",
        "command": "aider",
        "style": "aider",
        "prompt_args": ["--message", "{prompt}", "--yes", "--no-git"],
    },
    {
        "id": "goose",
        "name": "Goose CLI",
        "command": "goose",
        "style": "goose",
        "prompt_args": ["run", "-t", "{prompt}"],
    },
    {
        "id": "llm",
        "name": "LLM CLI",
        "command": "llm",
        "style": "llm",
        "prompt_args": ["{prompt}"],
    },
)


class DiscoverCLIAgentsRequest(BaseModel):
    verify: bool = True
    custom_commands: list[str] = Field(default_factory=list)


def _resolve_binary_in_shell(command: str) -> str | None:
    direct = shutil.which(command)
    if direct:
        return direct
    shell = os.environ.get("SHELL", "/bin/zsh")
    if not Path(shell).exists():
        shell = "/bin/sh"
    try:
        res = subprocess.run(
            [shell, "-lc", f"command -v {shlex.quote(command)}"],
            capture_output=True,
            text=True,
            timeout=3.0,
        )
        if res.returncode == 0 and res.stdout.strip():
            cand = res.stdout.strip().splitlines()[-1].strip()
            if cand and Path(cand).is_file():
                return cand
    except Exception:
        pass
    return None


def _probe_binary_version(binary_path: str) -> str:
    try:
        res = subprocess.run(
            [binary_path, "--version"],
            capture_output=True,
            text=True,
            timeout=3.0,
        )
        text = ((res.stdout or "") + "\n" + (res.stderr or "")).strip()
        if text:
            return text.splitlines()[0].strip()[:80]
    except Exception:
        pass
    return ""


def _probe_binary_help(binary_path: str) -> str:
    try:
        res = subprocess.run(
            [binary_path, "--help"],
            capture_output=True,
            text=True,
            timeout=3.0,
        )
        return ((res.stdout or "") + "\n" + (res.stderr or "")).strip()[:1600]
    except Exception:
        return ""


def discover_installed_cli_agents_sync(
    existing: list[RegisteredCLIAgent],
    custom_commands: list[str] | None = None,
) -> list[RegisteredCLIAgent]:
    """Scan local machine PATH for known & custom AI CLI binaries."""
    existing_by_cmd = {a.command: a for a in existing}
    discovered: list[RegisteredCLIAgent] = []
    seen: set[str] = set()

    for entry in AI_CLI_DISCOVERY_CATALOG:
        cmd = str(entry["command"])
        seen.add(cmd)
        resolved = _resolve_binary_in_shell(cmd)
        if not resolved:
            continue
        prev = existing_by_cmd.get(cmd)
        ver = _probe_binary_version(resolved)
        discovered.append(
            RegisteredCLIAgent(
                id=str(entry["id"]),
                name=str(entry["name"]),
                command=cmd,
                path=resolved,
                version=ver,
                invocation_style=str(entry["style"]),
                prompt_args=list(entry["prompt_args"]),
                verified=prev.verified if prev else False,
                verified_ok=prev.verified_ok if prev else None,
                verify_output=prev.verify_output if prev else "",
                auto_discovered=True,
            )
        )

    # Preserve previously registered custom CLIs that are still installed + check new custom cmds
    extra_cmds: list[str] = []
    for a in existing:
        if a.command not in seen:
            extra_cmds.append(a.command)
    for raw in custom_commands or []:
        c = raw.strip().split()[0] if raw.strip() else ""
        if c and c not in seen and c not in extra_cmds:
            extra_cmds.append(c)

    for cmd in extra_cmds:
        resolved = _resolve_binary_in_shell(cmd)
        if not resolved:
            continue
        prev = existing_by_cmd.get(cmd)
        ver = _probe_binary_version(resolved)
        discovered.append(
            RegisteredCLIAgent(
                id=prev.id if prev else cmd,
                name=prev.name if prev else f"{cmd} CLI",
                command=cmd,
                path=resolved,
                version=ver,
                invocation_style=prev.invocation_style if prev else "generic_prompt",
                prompt_args=(
                    list(prev.prompt_args) if prev and prev.prompt_args else ["-p", "{prompt}"]
                ),
                verified=prev.verified if prev else False,
                verified_ok=prev.verified_ok if prev else None,
                verify_output=prev.verify_output if prev else "",
                auto_discovered=False,
            )
        )

    return discovered


async def _infer_custom_cli_args_with_ai(
    settings: AppSettings, agent: RegisteredCLIAgent
) -> None:
    """Use configured AI (if available) to infer non-interactive prompt flags from --help."""
    if agent.invocation_style != "generic_prompt":
        return
    help_text = await asyncio.to_thread(_probe_binary_help, agent.path or agent.command)
    if not help_text:
        return
    try:
        llm = resolve_llm_provider(settings, role="chat")
        raw = await llm.complete(
            [
                LLMMessage(
                    "system",
                    "根据 CLI 工具的 --help 输出，判断如何以非交互单次问答模式传入 prompt。"
                    '只返回 JSON：{"prompt_args": ["-p", "{prompt}"], "name": "简短展示名"}。',
                ),
                LLMMessage(
                    "user",
                    f"CLI 命令：{agent.command}\n--help 输出：\n{help_text[:1200]}",
                ),
            ],
            temperature=0.1,
        )
        parsed = extract_json_payload(raw)
        if isinstance(parsed, dict):
            args = parsed.get("prompt_args")
            if isinstance(args, list) and all(isinstance(x, str) for x in args) and args:
                agent.prompt_args = args
            if isinstance(parsed.get("name"), str) and parsed["name"].strip():
                agent.name = parsed["name"].strip()[:40]
    except Exception:
        pass


async def _verify_single_cli_agent(agent: RegisteredCLIAgent) -> tuple[bool, str]:
    """Run a real non-interactive smoke test against the CLI to confirm auth & executability."""
    attempts: list[list[str]] = (
        [["--effort", "low"], []] if agent.invocation_style == "agy" else [[]]
    )
    last_err = ""
    for extra_args in attempts:
        provider = NativeCLIAgentProvider(
            cli_command=agent.command,
            fallback=None,
            timeout_seconds=45.0,
            invocation_style=agent.invocation_style,
            prompt_args=agent.prompt_args,
            binary_path=agent.path,
            extra_args=extra_args,
        )
        try:
            reply = await provider.complete(
                [LLMMessage("user", "Reply with only OK")],
                temperature=0.0,
            )
            snippet = reply.strip().replace("\n", " ")[:120]
            if reply.strip().upper() != "OK":
                raise ValueError(f"未收到预期口令 OK，实际输出：{snippet}")
            agent.verified = True
            agent.verified_ok = True
            agent.verify_output = f"实测通过：{snippet or 'OK'}"
            return (True, agent.verify_output)
        except Exception as exc:
            last_err = (str(exc).strip() or f"{type(exc).__name__}（请检查登录态或网络）")[:240]
            if extra_args and "effort" in last_err.lower():
                continue
            break

    agent.verified = False
    agent.verified_ok = False
    agent.verify_output = last_err
    return (False, last_err)


def _secrets_path(db: Database) -> Path:
    return db.db_path.parent / SECRETS_FILENAME


def load_provider_secrets(db: Database) -> dict[str, str]:
    path = _secrets_path(db)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict) or not all(isinstance(v, str) for v in raw.values()):
            raise ValueError("invalid secrets format")
    except FileNotFoundError:
        return {}
    except (ValueError, OSError) as exc:
        raise HTTPException(
            status_code=500,
            detail="无法读取 provider_secrets.json，请检查文件格式和权限。原文件未覆盖。",
        ) from exc
    return {k: v.strip() for k, v in raw.items() if v.strip()}


def save_provider_secret(db: Database, provider_id: str, api_key: str) -> None:
    secrets = load_provider_secrets(db)
    cleaned = api_key.strip()
    if cleaned:
        secrets[provider_id] = cleaned
    else:
        secrets.pop(provider_id, None)
    _write_secrets(db, secrets)


def _write_secrets(db: Database, secrets: dict[str, str]) -> None:
    path = _secrets_path(db)
    atomic_write_text(path, json.dumps(secrets, ensure_ascii=False, indent=2) + "\n")
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def mask_api_key(key: str) -> str:
    cleaned = key.strip()
    if not cleaned:
        return ""
    if len(cleaned) <= 8:
        return "*" * len(cleaned)
    return f"{cleaned[:4]}...{cleaned[-4:]}"


def resolve_provider_api_key(
    provider: APIProviderConfig,
) -> tuple[str | None, Literal["direct", "env", "none"]]:
    if provider.api_key.strip():
        return provider.api_key.strip(), "direct"
    if provider.api_key_env.strip():
        secret = get_env_secret(provider.api_key_env.strip())
        if secret:
            return secret, "env"
    return None, "none"


def load_settings(
    db: Database, default_general: GeneralSettings | None = None, *, with_secrets: bool = True
) -> AppSettings:
    with db.session() as conn:
        row = conn.execute(
            "SELECT value_json FROM app_settings WHERE key = ?", (SETTINGS_KEY,)
        ).fetchone()
    raw_dict = json.loads(row["value_json"]) if row is not None else None
    settings = AppSettings() if raw_dict is None else AppSettings.model_validate(raw_dict)
    # Existing users upgrading from earlier versions without `onboarding_completed` key
    # should not be blocked by the first-launch wizard.
    if (
        raw_dict is not None
        and "onboarding_completed" not in (raw_dict.get("general") or {})
    ):
        settings.general.onboarding_completed = True
    if default_general is not None:
        if not settings.general.data_root.strip():
            settings.general.data_root = default_general.data_root
        root_base = Path(settings.general.data_root or default_general.data_root).expanduser()
        if not settings.general.courses_dir.strip():
            settings.general.courses_dir = (
                str(root_base / "courses")
                if settings.general.data_root.strip()
                else default_general.courses_dir
            )
        if not settings.general.kb_dir.strip():
            settings.general.kb_dir = (
                str(root_base / "kb")
                if settings.general.data_root.strip()
                else default_general.kb_dir
            )
        if not settings.general.questions_dir.strip():
            settings.general.questions_dir = (
                str(root_base / "questions")
                if settings.general.data_root.strip()
                else default_general.questions_dir
            )
        if not settings.general.library_dir.strip():
            settings.general.library_dir = (
                str(root_base / "library")
                if settings.general.data_root.strip()
                else default_general.library_dir
            )
        if not settings.general.notes_dir.strip():
            settings.general.notes_dir = (
                str(root_base / "notes")
                if settings.general.data_root.strip()
                else default_general.notes_dir
            )
        if not settings.general.private_dir.strip():
            settings.general.private_dir = (
                str(root_base / "private")
                if settings.general.data_root.strip()
                else default_general.private_dir
            )
        if not settings.general.archives_dir.strip():
            settings.general.archives_dir = (
                str(root_base / "archives")
                if settings.general.data_root.strip()
                else default_general.archives_dir
            )
    secrets = load_provider_secrets(db) if with_secrets else {}
    for provider in settings.models.providers:
        provider.api_key = secrets.get(provider.id, "")
    return settings


def default_general_from_config(cfg: object) -> GeneralSettings:
    return GeneralSettings(
        data_root=str(getattr(cfg, "data_dir", "")),
        courses_dir=str(getattr(cfg, "courses_dir", "")),
        kb_dir=str(getattr(cfg, "kb_dir", "")),
        library_dir=str(getattr(cfg, "library_dir", "")),
        questions_dir=str(getattr(cfg, "questions_dir", "")),
        notes_dir=str(getattr(cfg, "notes_dir", "")),
        private_dir=str(getattr(cfg, "private_dir", "")),
        archives_dir=str(getattr(cfg, "archives_dir", "")),
    )


def detect_mineru_available(command: str = "mineru") -> bool:
    cmd = (command or "mineru").strip() or "mineru"
    return _resolve_binary_in_shell(cmd) is not None


def selected_workspace(db: Database) -> GeneralSettings | None:
    with db.session() as conn:
        row = conn.execute(
            "SELECT value_json FROM app_settings WHERE key='selected_workspace'"
        ).fetchone()
    return GeneralSettings.model_validate_json(row[0]) if row else None


def apply_general_paths_to_app(
    app: object, general: GeneralSettings, *, prepare_only: bool = False
) -> None:
    """Hot-apply user-configured storage paths to running services."""
    state = getattr(app, "state", None)
    if state is None:
        return
    cfg = state.config
    # Validate every directory before changing any live service.
    for value in (
        general.data_root,
        general.courses_dir,
        general.kb_dir,
        general.library_dir,
        general.questions_dir,
        general.notes_dir,
        general.private_dir,
        general.archives_dir,
    ):
        if value.strip():
            Path(value).expanduser().resolve().mkdir(parents=True, exist_ok=True)
    if prepare_only:
        (Path(general.data_root) / "profile").mkdir(parents=True, exist_ok=True)
        return
    if general.data_root.strip():
        root = Path(general.data_root).expanduser().resolve()
        cfg.data_dir = root
        cfg.profile_dir = root / "profile"
        cfg.profile_dir.mkdir(parents=True, exist_ok=True)
    if general.courses_dir.strip():
        c_dir = Path(general.courses_dir).expanduser().resolve()
        cfg.courses_dir = c_dir
        state.course_fs.courses_dir = c_dir
    if general.kb_dir.strip():
        k_dir = Path(general.kb_dir).expanduser().resolve()
        cfg.kb_dir = k_dir
        state.kb.kb_dir = k_dir
    if general.questions_dir.strip():
        q_dir = Path(general.questions_dir).expanduser().resolve()
        cfg.questions_dir = q_dir
        if hasattr(state, "question_service"):
            state.question_service.questions_dir = q_dir
    if general.library_dir.strip():
        l_dir = Path(general.library_dir).expanduser().resolve()
        cfg.library_dir = l_dir
        if hasattr(state, "library_service"):
            state.library_service.library_dir = l_dir
    if general.notes_dir.strip():
        n_dir = Path(general.notes_dir).expanduser().resolve()
        cfg.notes_dir = n_dir
    if general.private_dir.strip():
        p_dir = Path(general.private_dir).expanduser().resolve()
        cfg.private_dir = p_dir
    if general.archives_dir.strip():
        a_dir = Path(general.archives_dir).expanduser().resolve()
        cfg.archives_dir = a_dir


def save_settings(db: Database, settings: AppSettings) -> AppSettings:
    payload = settings.model_dump(mode="json")
    with db.session() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO app_settings(key, value_json) VALUES (?, ?)",
            (SETTINGS_KEY, json.dumps(payload, ensure_ascii=False)),
        )
    return settings


def detect_cli_agents() -> list[CLIStatusItem]:
    items: list[CLIStatusItem] = []
    for label, cmd in CLI_CANDIDATES:
        resolved = shutil.which(cmd)
        items.append(
            CLIStatusItem(
                name=label,
                command=cmd,
                available=resolved is not None,
                path=resolved,
            )
        )
    return items


def build_provider_status(settings: AppSettings) -> list[ProviderRuntimeStatus]:
    statuses: list[ProviderRuntimeStatus] = []
    for p in settings.models.providers:
        key, source = resolve_provider_api_key(p)
        configured = key is not None or (p.kind == "ollama" and not p.api_key_env.strip())
        statuses.append(
            ProviderRuntimeStatus(
                id=p.id,
                api_key_env=p.api_key_env,
                api_key_configured=configured,
                key_source=source,
                masked_key=mask_api_key(key) if (key and source == "direct") else "",
            )
        )
    return statuses


@router.get("/health")
async def health(request: Request) -> dict[str, object]:
    db: Database = request.app.state.db
    return {
        "status": "ok",
        "version": __version__,
        "vec_available": db.vec_available,
    }


def _detect_legacy_data_dir(active_db_path: Path) -> str | None:
    """Detect legacy v1.1.0 ~/projects/data/organon.db when running from a different data root."""
    try:
        legacy_dir = (Path.home() / "projects" / "data").resolve()
        legacy_db = legacy_dir / "organon.db"
        active_dir = active_db_path.resolve().parent
        if legacy_db.is_file() and legacy_dir != active_dir:
            return str(legacy_dir)
    except OSError:
        return None
    return None


@router.get("/settings", response_model=SettingsResponse)
async def get_settings(request: Request) -> SettingsResponse:
    db: Database = request.app.state.db
    default_gen = default_general_from_config(request.app.state.config)
    settings = load_settings(db, default_general=default_gen)
    # On a fresh machine with no registered CLI agents yet, auto-detect installed AI CLIs
    if not settings.models.registered_cli_agents:
        auto_found = await asyncio.to_thread(discover_installed_cli_agents_sync, [], None)
        settings = load_settings(db, default_general=default_gen)
        if auto_found and not settings.models.registered_cli_agents:
            settings.models.registered_cli_agents = auto_found
            save_settings(db, settings)
    if request.app.state.pending_workspace:
        settings.general = request.app.state.pending_workspace
    return SettingsResponse(
        settings=settings,
        cli_agents=detect_cli_agents(),
        provider_status=build_provider_status(settings),
        vec_available=db.vec_available,
        mineru_available=detect_mineru_available(settings.rag.mineru_command),
        legacy_data_dir=_detect_legacy_data_dir(db.db_path),
        requires_restart=Path(settings.general.data_root).resolve() != db.db_path.parent,
    )


@router.post("/models/cli/discover")
async def discover_cli_models(
    payload: DiscoverCLIAgentsRequest, request: Request
) -> dict[str, Any]:
    """Auto-scan machine for AI CLI tools, optionally infer args & run real smoke verification."""
    db: Database = request.app.state.db
    default_gen = default_general_from_config(request.app.state.config)
    settings = load_settings(db, default_general=default_gen)

    discovered = await asyncio.to_thread(
        discover_installed_cli_agents_sync,
        settings.models.registered_cli_agents,
        payload.custom_commands,
    )

    for agent in discovered:
        if agent.invocation_style == "generic_prompt":
            await _infer_custom_cli_args_with_ai(settings, agent)

    verified_count = 0
    if payload.verify and discovered:
        results = await asyncio.gather(
            *(_verify_single_cli_agent(a) for a in discovered),
            return_exceptions=False,
        )
        verified_count = sum(1 for ok, _ in results if ok)

    # Preserve edits made while discovery or smoke tests were awaiting the CLI.
    latest = load_settings(db, default_general=default_gen)
    before = {a.command: a for a in settings.models.registered_cli_agents}
    current = {a.command: a for a in latest.models.registered_cli_agents}
    found = {a.command: a for a in discovered}
    for cmd in before.keys() | current.keys():
        if current.get(cmd) != before.get(cmd):
            if cmd in current:
                found[cmd] = current[cmd]
            else:
                found.pop(cmd, None)
    latest.models.registered_cli_agents = list(found.values())
    save_settings(db, latest)
    reloaded = load_settings(db, default_general=default_gen)
    resp = SettingsResponse(
        settings=reloaded,
        cli_agents=detect_cli_agents(),
        provider_status=build_provider_status(reloaded),
        vec_available=db.vec_available,
    )
    return {
        "discovered_count": len(discovered),
        "verified_count": verified_count,
        "agents": [a.model_dump() for a in discovered],
        "settings_response": resp.model_dump(),
    }


@router.post("/models/cli/{agent_id}/verify")
async def verify_cli_model(agent_id: str, request: Request) -> dict[str, Any]:
    """Run real smoke-test verification on a registered CLI AI engine."""
    db: Database = request.app.state.db
    default_gen = default_general_from_config(request.app.state.config)
    settings = load_settings(db, default_general=default_gen)
    agent = next(
        (
            a
            for a in settings.models.registered_cli_agents
            if a.id == agent_id or a.command == agent_id
        ),
        None,
    )
    if agent is None:
        raise HTTPException(status_code=404, detail=f"CLI agent '{agent_id}' not found")

    original = agent.model_copy(deep=True)
    ok, output = await _verify_single_cli_agent(agent)
    latest = load_settings(db, default_general=default_gen)
    current = next((a for a in latest.models.registered_cli_agents if a.id == agent.id), None)
    if current != original:
        raise HTTPException(409, "验证期间 CLI 配置已变更，请重新验证")
    current.verified = agent.verified
    current.verified_ok = agent.verified_ok
    current.verify_output = agent.verify_output
    save_settings(db, latest)
    reloaded = load_settings(db, default_general=default_gen)
    resp = SettingsResponse(
        settings=reloaded,
        cli_agents=detect_cli_agents(),
        provider_status=build_provider_status(reloaded),
        vec_available=db.vec_available,
    )
    return {
        "ok": ok,
        "output": output,
        "agent": agent.model_dump(),
        "settings_response": resp.model_dump(),
    }


@router.patch("/settings", response_model=SettingsResponse)
async def patch_settings(payload: SettingsPatchRequest, request: Request) -> SettingsResponse:
    db: Database = request.app.state.db
    default_gen = default_general_from_config(request.app.state.config)
    current = load_settings(db, default_general=default_gen)
    updated = current.model_copy(
        update={
            k: v
            for k, v in (
                ("general", payload.general),
                ("profile", payload.profile),
                ("appearance", payload.appearance),
                ("models", payload.models),
                ("rag", payload.rag),
            )
            if v is not None
        }
    )
    if payload.profile is not None:
        updated.profile = ProfileSettings(
            display_name=payload.profile.display_name.strip()[:60],
            email=payload.profile.email.strip()[:120],
            avatar_filename=current.profile.avatar_filename,
        )
    if payload.general is not None:
        resolved_root = Path(
            payload.general.data_root.strip() or current.general.data_root or default_gen.data_root
        ).expanduser().resolve()
        updated.general = GeneralSettings(
            data_root=str(resolved_root),
            courses_dir=str(
                Path(payload.general.courses_dir.strip() or (resolved_root / "courses"))
                .expanduser()
                .resolve()
            ),
            kb_dir=str(
                Path(payload.general.kb_dir.strip() or (resolved_root / "kb"))
                .expanduser()
                .resolve()
            ),
            library_dir=str(
                Path(payload.general.library_dir.strip() or (resolved_root / "library"))
                .expanduser()
                .resolve()
            ),
            questions_dir=str(
                Path(payload.general.questions_dir.strip() or (resolved_root / "questions"))
                .expanduser()
                .resolve()
            ),
            notes_dir=str(
                Path(payload.general.notes_dir.strip() or (resolved_root / "notes"))
                .expanduser()
                .resolve()
            ),
            private_dir=str(
                Path(payload.general.private_dir.strip() or (resolved_root / "private"))
                .expanduser()
                .resolve()
            ),
            archives_dir=str(
                Path(payload.general.archives_dir.strip() or (resolved_root / "archives"))
                .expanduser()
                .resolve()
            ),
            onboarding_completed=payload.general.onboarding_completed,
        )
        # Guard: archives_dir must never sit inside courses_dir or questions_dir
        arch_p = Path(updated.general.archives_dir).resolve()
        for forbidden in (
            Path(updated.general.courses_dir).resolve(),
            Path(updated.general.questions_dir).resolve(),
        ):
            if arch_p == forbidden or arch_p.is_relative_to(forbidden):
                raise HTTPException(
                    400, "归档目录不能位于课程目录或题库目录内部，请选择独立路径"
                )
        try:
            switching = resolved_root != db.db_path.parent
            apply_general_paths_to_app(request.app, updated.general, prepare_only=switching)
        except OSError as exc:
            raise HTTPException(400, f"无法使用存储目录：{exc}") from exc
    if payload.models is not None:
        existing = load_provider_secrets(db)
        retained = {p.id for p in updated.models.providers}
        secrets = {k: v for k, v in existing.items() if k in retained}
        for provider in updated.models.providers:
            if provider.api_key.strip():
                secrets[provider.id] = provider.api_key.strip()
        if secrets != existing:
            _write_secrets(db, secrets)
    try:
        selection = updated.general
        if payload.general is not None and switching:
            updated.general = current.general
        save_settings(db, updated)
        if payload.general is not None:
            with request.app.state.launch_db.session() as conn:
                conn.execute(
                    "INSERT OR REPLACE INTO app_settings(key,value_json) "
                    "VALUES ('selected_workspace', ?)", (selection.model_dump_json(),),
                )
            request.app.state.pending_workspace = selection if switching else None
    except Exception:
        if payload.general is not None:
            apply_general_paths_to_app(request.app, current.general)
        raise
    watcher_mgr = getattr(request.app.state, "watcher_manager", None)
    if watcher_mgr is not None:
        await watcher_mgr.restart_if_paths_changed()
    reloaded = load_settings(db, default_general=default_gen)
    requires_restart = request.app.state.pending_workspace is not None
    if requires_restart:
        reloaded.general = request.app.state.pending_workspace
    return SettingsResponse(
        settings=reloaded,
        cli_agents=detect_cli_agents(),
        provider_status=build_provider_status(reloaded),
        vec_available=db.vec_available,
        mineru_available=detect_mineru_available(reloaded.rag.mineru_command),
        legacy_data_dir=_detect_legacy_data_dir(db.db_path),
        requires_restart=requires_restart,
    )


def _profile_dir(request: Request) -> Path:
    p_dir = Path(request.app.state.config.data_dir) / "profile"
    p_dir.mkdir(parents=True, exist_ok=True)
    return p_dir


@router.post("/settings/profile/avatar", response_model=SettingsResponse)
async def upload_profile_avatar(
    request: Request, file: Annotated[UploadFile, File(...)]
) -> SettingsResponse:
    raw = await file.read(MAX_AVATAR_BYTES + 1)
    if len(raw) == 0:
        raise HTTPException(status_code=400, detail="头像文件不能为空")
    if len(raw) > MAX_AVATAR_BYTES:
        raise HTTPException(status_code=413, detail="头像图片不能大于 1MB")

    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in ALLOWED_AVATAR_EXTS:
        ctype = (file.content_type or "").lower()
        inv = {v: k for k, v in ALLOWED_AVATAR_EXTS.items()}
        suffix = inv.get(ctype, "")
    if suffix not in ALLOWED_AVATAR_EXTS:
        raise HTTPException(status_code=400, detail="仅支持 PNG、JPG、WebP 或 GIF 图片")

    db: Database = request.app.state.db
    default_gen = default_general_from_config(request.app.state.config)
    settings = load_settings(db, default_general=default_gen)

    p_dir = _profile_dir(request)
    previous = settings.profile.avatar_filename
    fname = f"avatar_{uuid.uuid4().hex}{suffix}"
    target = p_dir / fname
    with target.open("xb") as fh:
        fh.write(raw)
    settings.profile.avatar_filename = fname
    try:
        save_settings(db, settings)
    except Exception:
        target.unlink(missing_ok=True)
        raise
    if previous:
        (p_dir / Path(previous).name).unlink(missing_ok=True)
    reloaded = load_settings(db, default_general=default_gen)
    return SettingsResponse(
        settings=reloaded,
        cli_agents=detect_cli_agents(),
        provider_status=build_provider_status(reloaded),
        vec_available=db.vec_available,
        mineru_available=detect_mineru_available(reloaded.rag.mineru_command),
        legacy_data_dir=_detect_legacy_data_dir(db.db_path),
    )


@router.get("/settings/profile/avatar")
async def get_profile_avatar(request: Request) -> FileResponse:
    db: Database = request.app.state.db
    settings = load_settings(db)
    fname = settings.profile.avatar_filename.strip()
    if not fname:
        raise HTTPException(status_code=404, detail="未设置头像")
    target = _profile_dir(request) / Path(fname).name
    if not target.is_file():
        raise HTTPException(status_code=404, detail="头像文件不存在")
    media_type = ALLOWED_AVATAR_EXTS.get(target.suffix.lower(), "application/octet-stream")
    return FileResponse(target, media_type=media_type)


@router.delete("/settings/profile/avatar", response_model=SettingsResponse)
async def delete_profile_avatar(request: Request) -> SettingsResponse:
    db: Database = request.app.state.db
    default_gen = default_general_from_config(request.app.state.config)
    settings = load_settings(db, default_general=default_gen)
    previous = settings.profile.avatar_filename
    settings.profile.avatar_filename = ""
    save_settings(db, settings)
    if previous:
        (_profile_dir(request) / Path(previous).name).unlink(missing_ok=True)
    reloaded = load_settings(db, default_general=default_gen)
    return SettingsResponse(
        settings=reloaded,
        cli_agents=detect_cli_agents(),
        provider_status=build_provider_status(reloaded),
        vec_available=db.vec_available,
        mineru_available=detect_mineru_available(reloaded.rag.mineru_command),
        legacy_data_dir=_detect_legacy_data_dir(db.db_path),
    )


@router.put("/settings/providers/{provider_id}/api-key", response_model=SettingsResponse)
async def set_provider_api_key(
    provider_id: str, payload: ProviderApiKeyRequest, request: Request
) -> SettingsResponse:
    db: Database = request.app.state.db
    settings = load_settings(db)
    provider = next((p for p in settings.models.providers if p.id == provider_id), None)
    if provider is None:
        raise HTTPException(status_code=404, detail=f"Provider '{provider_id}' not found")
    save_provider_secret(db, provider_id, payload.api_key)
    reloaded = load_settings(db)
    return SettingsResponse(
        settings=reloaded,
        cli_agents=detect_cli_agents(),
        provider_status=build_provider_status(reloaded),
        vec_available=db.vec_available,
    )


@router.post("/settings/test-provider/{provider_id}")
async def test_provider(provider_id: str, request: Request) -> dict[str, object]:
    db: Database = request.app.state.db
    settings = load_settings(db)
    provider = next((p for p in settings.models.providers if p.id == provider_id), None)
    if provider is None:
        raise HTTPException(status_code=404, detail=f"Provider '{provider_id}' not found")

    api_key, key_source = resolve_provider_api_key(provider)
    if provider.kind != "ollama" and not api_key:
        return {
            "ok": False,
            "provider_id": provider_id,
            "message": "未配置 API Key，请直接填入 API Key 或在系统中设置对应环境变量",
        }

    url = provider.base_url.rstrip("/") + "/models"
    headers: dict[str, str] = {}
    if api_key:
        if provider.kind == "anthropic":
            headers["x-api-key"] = api_key
            headers["anthropic-version"] = "2023-06-01"
        else:
            headers["Authorization"] = f"Bearer {api_key}"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(url, headers=headers)
        if resp.status_code < 400:
            source_label = (
                "手动 Key"
                if key_source == "direct"
                else "环境变量"
                if key_source == "env"
                else "免鉴权"
            )
            return {
                "ok": True,
                "provider_id": provider_id,
                "message": f"连接成功（{source_label} · HTTP {resp.status_code}）",
            }
        return {
            "ok": False,
            "provider_id": provider_id,
            "message": f"接口返回异常 (HTTP {resp.status_code})",
        }
    except Exception as exc:
        return {
            "ok": False,
            "provider_id": provider_id,
            "message": f"连接失败: {exc}",
        }


def _collect_dependency_versions() -> dict[str, str]:
    pkgs = (
        ("FastAPI", "fastapi"),
        ("Uvicorn", "uvicorn"),
        ("Pydantic", "pydantic"),
        ("PyMuPDF", "PyMuPDF"),
        ("sqlite-vec", "sqlite-vec"),
        ("OpenAI SDK", "openai"),
        ("HTTPX", "httpx"),
        ("mobi", "mobi"),
        ("watchfiles", "watchfiles"),
    )
    versions: dict[str, str] = {"Python": platform.python_version()}
    for label, dist in pkgs:
        try:
            versions[label] = importlib.metadata.version(dist)
        except importlib.metadata.PackageNotFoundError:
            continue
    return versions


@router.get("/about", response_model=AboutResponse)
async def get_about(request: Request) -> AboutResponse:
    db: Database = request.app.state.db
    return AboutResponse(
        version="0.1",
        description=(
            "面向硬核自学的本地优先、按需式交互学习工作台，"
            "融合全局知识库混合检索、双引擎 AI 协作、块级流式讲义与真实终端联动。"
        ),
        license="MIT License",
        python_version=platform.python_version(),
        vec_available=db.vec_available,
        dependencies=_collect_dependency_versions(),
    )
