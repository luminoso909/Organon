"""Real interactive POSIX PTY terminal over WebSocket with foreground-process busy detection."""

from __future__ import annotations

import asyncio
import codecs
import json
import os
import platform
import shlex
import shutil
import signal
import struct
import subprocess
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

try:
    import fcntl
    import pty
    import termios

    _HAS_POSIX_PTY = True
except ImportError:  # Windows does not provide POSIX pty/termios/fcntl
    fcntl = None  # type: ignore[assignment]
    pty = None  # type: ignore[assignment]
    termios = None  # type: ignore[assignment]
    _HAS_POSIX_PTY = False

import anyio
from fastapi import APIRouter, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

from organon.models.settings import TerminalShortcut
from organon.providers.llm import LLMMessage, extract_json_payload, resolve_llm_provider
from organon.routers.settings import (
    default_general_from_config,
    load_settings,
    save_settings,
)

router = APIRouter(tags=["terminal"])

KNOWN_INSTALL_RECIPES: dict[str, dict[str, Any]] = {
    "codex": {
        "summary": "Codex CLI（OpenAI）可通过 npm 全局安装。",
        "install_commands": ["npm install -g @openai/codex", "codex --version"],
        "recommended_command": "codex",
        "notes": "安装完成后在终端执行 codex 即可启动并按提示完成登录。",
    },
    "claude": {
        "summary": "Claude Code CLI（Anthropic）可通过 npm 全局安装。",
        "install_commands": ["npm install -g @anthropic-ai/claude-code", "claude --version"],
        "recommended_command": "claude",
        "notes": "安装完成后执行 claude 按引导登录或配置 ANTHROPIC_API_KEY。",
    },
    "aider": {
        "summary": "Aider 终端编程助手可通过 uv tool 或 pip 安装。",
        "install_commands": ["uv tool install aider-chat", "aider --version"],
        "recommended_command": "aider",
        "notes": "可搭配 DeepSeek / OpenAI / Anthropic API Key 使用。",
    },
}


class TerminalShortcutTestRequest(BaseModel):
    label: str = ""
    command: str


class TerminalShortcutAssistRequest(BaseModel):
    label: str = ""
    command: str
    probe_output: str = ""
    user_feedback: str = ""


def resolve_terminal_root(app: Any) -> Path:
    """Default terminal cwd: the client's local file storage root."""
    cfg = app.state.config
    c_parent = Path(cfg.courses_dir).expanduser().resolve().parent
    k_parent = Path(cfg.kb_dir).expanduser().resolve().parent
    q_parent = Path(cfg.questions_dir).expanduser().resolve().parent
    if c_parent == k_parent == q_parent:
        root = c_parent
    else:
        root = Path(cfg.data_dir).expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    return root


def _extract_primary_binary(command: str) -> str:
    try:
        tokens = shlex.split(command.strip())
    except ValueError:
        tokens = command.strip().split()
    for tok in tokens:
        if "=" in tok and not tok.startswith("-") and tok.split("=", 1)[0].isidentifier():
            continue
        return tok
    return ""


def _detect_package_managers() -> list[str]:
    candidates = ("brew", "npm", "pnpm", "uv", "pip3", "pip", "cargo", "python3")
    return [m for m in candidates if shutil.which(m) is not None]


def _probe_command_sync(command: str, cwd: Path) -> dict[str, Any]:
    binary = _extract_primary_binary(command)
    if not binary:
        return {
            "ok": False,
            "binary": "",
            "resolved_path": None,
            "platform": f"{platform.system()} ({platform.machine()})",
            "available_managers": _detect_package_managers(),
            "cwd": str(cwd),
            "probe_output": "命令为空，请先填写要执行的终端命令。",
            "diagnosis": "命令为空",
        }

    shell = os.environ.get("SHELL", "/bin/zsh")
    if not Path(shell).exists():
        shell = "/bin/sh"

    resolved_path = shutil.which(binary)
    if not resolved_path:
        try:
            res = subprocess.run(
                [shell, "-lc", f"command -v {shlex.quote(binary)}"],
                cwd=str(cwd),
                capture_output=True,
                text=True,
                timeout=4.0,
            )
            if res.returncode == 0 and res.stdout.strip():
                resolved_path = res.stdout.strip().splitlines()[-1].strip()
        except Exception:
            resolved_path = None

    if not resolved_path:
        return {
            "ok": False,
            "binary": binary,
            "resolved_path": None,
            "platform": f"{platform.system()} ({platform.machine()})",
            "available_managers": _detect_package_managers(),
            "cwd": str(cwd),
            "probe_output": f"zsh: command not found: {binary}",
            "diagnosis": (
                f"未在本机 PATH 中检测到 `{binary}`，"
                "可点击「AI 安装与调试」自动给出安装与调试步骤。"
            ),
        }

    # Try safe non-blocking --version check to confirm runnable binary
    version_out = ""
    try:
        v_res = subprocess.run(
            [shell, "-lc", f"{shlex.quote(binary)} --version"],
            cwd=str(cwd),
            capture_output=True,
            text=True,
            timeout=3.5,
        )
        combined = ((v_res.stdout or "") + "\n" + (v_res.stderr or "")).strip()
        version_out = combined[:320]
    except subprocess.TimeoutExpired:
        version_out = "(已找到可执行程序，--version 检查超时，可能为交互式命令)"
    except Exception as exc:
        version_out = str(exc)

    return {
        "ok": True,
        "binary": binary,
        "resolved_path": resolved_path,
        "platform": f"{platform.system()} ({platform.machine()})",
        "available_managers": _detect_package_managers(),
        "cwd": str(cwd),
        "probe_output": version_out or f"已解析路径：{resolved_path}",
        "diagnosis": f"命令 `{binary}` 已就绪（{resolved_path}），可在右侧终端一键启动。",
    }


@dataclass
class ActiveTerminalSession:
    master_fd: int
    shell_pid: int


def _set_winsize(fd: int, rows: int, cols: int) -> None:
    if not _HAS_POSIX_PTY:
        return
    winsize = struct.pack("HHHH", max(4, rows), max(20, cols), 0, 0)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)


def _lookup_process_name(pgid: int) -> str:
    try:
        out = subprocess.check_output(
            ["ps", "-o", "comm=", "-g", str(pgid)],
            stderr=subprocess.DEVNULL,
            timeout=0.5,
        )
        names = [
            Path(line.strip()).name
            for line in out.decode("utf-8", errors="replace").splitlines()
            if line.strip()
        ]
        # Prefer non-shell process names if multiple exist in the group
        for n in names:
            if n not in {"zsh", "-zsh", "bash", "-bash", "sh", "-sh", "ps"}:
                return n
        return names[0] if names else ""
    except Exception:
        return ""


def _find_active_child_process(shell_pid: int) -> str:
    """Fallback check: detect any non-shell child process spawned by the PTY shell."""
    try:
        out = subprocess.check_output(
            ["ps", "-axo", "pid=,ppid=,comm="],
            stderr=subprocess.DEVNULL,
            timeout=0.5,
        )
        for line in out.decode("utf-8", errors="replace").splitlines():
            parts = line.strip().split(None, 2)
            if len(parts) < 3:
                continue
            try:
                pid = int(parts[0])
                ppid = int(parts[1])
            except ValueError:
                continue
            if ppid != shell_pid or pid == shell_pid:
                continue
            name = Path(parts[2].strip()).name
            if name and name not in {"zsh", "-zsh", "bash", "-bash", "sh", "-sh", "ps"}:
                return name
        return ""
    except Exception:
        return ""


def inspect_pty_foreground(master_fd: int, shell_pid: int) -> tuple[bool, str]:
    """Return (busy, foreground_process_name) via controlling PTY PGID + child-process fallback."""
    try:
        fg_pgid = os.tcgetpgrp(master_fd)
    except OSError:
        fg_pgid = -1
    if fg_pgid > 0 and fg_pgid != shell_pid:
        proc_name = _lookup_process_name(fg_pgid) or _find_active_child_process(shell_pid)
        return (True, proc_name or "active-process")
    child_name = _find_active_child_process(shell_pid)
    if child_name:
        return (True, child_name)
    return (False, "")


def get_terminal_runtime_status(app: Any) -> dict[str, Any]:
    session: ActiveTerminalSession | None = getattr(app.state, "active_terminal", None)
    if session is None:
        return {"connected": False, "busy": False, "process": ""}
    busy, proc_name = inspect_pty_foreground(session.master_fd, session.shell_pid)
    return {"connected": True, "busy": busy, "process": proc_name}


@router.get("/api/terminal/status")
async def terminal_status(request: Request) -> dict[str, Any]:
    status = get_terminal_runtime_status(request.app)
    status["default_cwd"] = str(resolve_terminal_root(request.app))
    return status


@router.post("/api/terminal/shortcuts/test")
async def test_terminal_shortcut(
    payload: TerminalShortcutTestRequest, request: Request
) -> dict[str, Any]:
    cwd = resolve_terminal_root(request.app)
    return await asyncio.to_thread(_probe_command_sync, payload.command, cwd)


@router.post("/api/terminal/shortcuts/generate-from-cli")
async def generate_terminal_shortcuts_from_cli(request: Request) -> dict[str, Any]:
    """Generate terminal shortcut entries from registered CLI agents (AI-assisted with fallback)."""
    db = request.app.state.db
    default_gen = default_general_from_config(request.app.state.config)
    settings = load_settings(db, default_general=default_gen)
    agents = list(settings.models.registered_cli_agents or [])
    if not agents:
        raise HTTPException(
            status_code=400,
            detail="「模型」中暂无已注册的本机 CLI，请先前往「设置 → 模型」扫描或注册 CLI。",
        )

    existing_shortcuts = list(settings.models.terminal_shortcuts or [])
    existing_cmds = {s.command.strip().lower() for s in existing_shortcuts if s.command.strip()}
    pending_agents = [a for a in agents if a.command.strip().lower() not in existing_cmds]
    if not pending_agents:
        return {
            "added_count": 0,
            "used_ai": False,
            "shortcuts": [s.model_dump() for s in existing_shortcuts],
            "message": "已注册的 CLI 均已有对应的终端快捷命令，无需重复生成。",
        }

    agent_specs = [
        {
            "id": a.id,
            "name": a.name,
            "command": a.command,
            "version": a.version,
            "path": a.path,
            "invocation_style": a.invocation_style,
        }
        for a in pending_agents
    ]

    ai_items: list[dict[str, str]] = []
    used_ai = False
    sys_prompt = (
        "你是命令行与 AI CLI 工具配置助手。请根据用户已注册的本机 CLI 列表，"
        "为每个 CLI 生成一条简洁的终端交互快捷命令条目（用于在右侧交互终端一键启动该 CLI）。\n"
        "规则：\n"
        "1. label 保持极简（3~10 字符，如 agy / claude / codex / gemini），方便显示在终端顶栏；\n"
        "2. command 必须是可以直接在交互终端执行的启动命令"
        "（通常直接是该 CLI 命令名，不要附带 -p 等非交互参数）；\n"
        "3. notes 用一句话简明说明用途或版本。\n"
        "严格只返回 JSON 数组：\n"
        '[{"label": "codex", "command": "codex", "notes": "OpenAI Codex CLI 交互终端"}]'
    )
    try:
        llm = resolve_llm_provider(settings, role="chat")
        raw = await llm.complete(
            [
                LLMMessage("system", sys_prompt),
                LLMMessage("user", json.dumps(agent_specs, ensure_ascii=False)),
            ],
            temperature=0.1,
        )
        parsed = extract_json_payload(raw)
        if isinstance(parsed, list):
            for entry in parsed:
                if not isinstance(entry, dict):
                    continue
                cmd = str(entry.get("command") or "").strip()
                lbl = str(entry.get("label") or cmd).strip()[:24]
                notes = str(entry.get("notes") or "").strip()[:120]
                if cmd and cmd.lower() not in existing_cmds:
                    ai_items.append({"label": lbl, "command": cmd, "notes": notes})
            if ai_items:
                used_ai = True
    except Exception:
        ai_items = []

    # Ensure every pending registered CLI is covered even if AI omitted one or was unavailable
    covered_cmds = {item["command"].strip().lower() for item in ai_items}
    for a in pending_agents:
        cmd = a.command.strip()
        if not cmd or cmd.lower() in covered_cmds or cmd.lower() in existing_cmds:
            continue
        ver_suffix = f"（{a.version}）" if a.version else ""
        ai_items.append(
            {
                "label": cmd[:24],
                "command": cmd,
                "notes": f"{a.name}{ver_suffix}"[:120],
            }
        )
        covered_cmds.add(cmd.lower())

    cwd = resolve_terminal_root(request.app)
    probes = await asyncio.gather(
        *(asyncio.to_thread(_probe_command_sync, item["command"], cwd) for item in ai_items)
    )

    new_shortcuts: list[TerminalShortcut] = []
    for item, probe in zip(ai_items, probes, strict=False):
        ok = bool(probe.get("ok"))
        new_shortcuts.append(
            TerminalShortcut(
                id=f"term-{uuid.uuid4().hex[:8]}",
                label=item["label"],
                command=item["command"],
                notes=item["notes"],
                verified=ok,
                last_test_ok=ok,
                last_test_output=str(probe.get("diagnosis") or probe.get("probe_output") or ""),
            )
        )

    latest = load_settings(db, default_general=default_gen)
    latest_existing = list(latest.models.terminal_shortcuts or [])
    latest_cmds = {s.command.strip().lower() for s in latest_existing if s.command.strip()}
    actually_added = [s for s in new_shortcuts if s.command.strip().lower() not in latest_cmds]
    latest.models.terminal_shortcuts = [*latest_existing, *actually_added]
    save_settings(db, latest)

    return {
        "added_count": len(actually_added),
        "used_ai": used_ai,
        "shortcuts": [s.model_dump() for s in latest.models.terminal_shortcuts],
        "message": (
            f"已根据「模型」中已注册的 CLI 自动生成 {len(actually_added)} 条终端快捷命令。"
            if actually_added
            else "已注册的 CLI 均已有对应的终端快捷命令。"
        ),
    }


@router.post("/api/terminal/shortcuts/ai-assist")
async def ai_assist_terminal_shortcut(
    payload: TerminalShortcutAssistRequest, request: Request
) -> dict[str, Any]:
    cwd = resolve_terminal_root(request.app)
    probe = await asyncio.to_thread(_probe_command_sync, payload.command, cwd)
    binary = str(probe.get("binary") or _extract_primary_binary(payload.command)).strip()
    managers = probe.get("available_managers") or []
    plat = probe.get("platform") or f"{platform.system()} ({platform.machine()})"
    probe_text = payload.probe_output.strip() or str(probe.get("probe_output") or "")
    settings = load_settings(request.app.state.db)

    sys_prompt = (
        "你是 macOS / Linux 命令行与 AI CLI 工具环境调试专家。\n"
        "用户想在 Organon 内置交互终端里配置并运行一个自定义快捷命令。\n"
        "请根据命令名、本机平台、可用包管理器和报错信息，给出精准、可直接复制在终端运行的"
        "安装/依赖修复/调试命令（优先使用本机已安装的包管理器如 brew/npm/uv/pip3/cargo，"
        "避免需要 sudo 的危险操作，不要捏造不存在的包名）。\n"
        "严格只返回 JSON 对象：\n"
        '{"summary": "一句话诊断与安装思路", '
        '"install_commands": ["安装或调试命令1", "验证命令2"], '
        '"recommended_command": "建议保存的最终启动命令", '
        '"notes": "环境变量/登录提示或注意事项"}'
    )
    user_prompt = (
        f"快捷名称：{payload.label.strip() or binary}\n"
        f"用户输入命令：{payload.command.strip()}\n"
        f"主程序名：{binary}\n"
        f"本机平台：{plat}\n"
        f"终端默认目录：{cwd}\n"
        f"本机可用包管理器：{', '.join(managers) or '未知'}\n"
        f"当前检测状态：{'可用' if probe['ok'] else '不可用'}\n"
        f"检测/终端报错输出：\n{probe_text[:1200]}\n"
        f"用户补充说明：{payload.user_feedback.strip() or '无'}"
    )

    plan: dict[str, Any] | None = None
    try:
        llm = resolve_llm_provider(settings, role="chat")
        raw = await llm.complete(
            [LLMMessage("system", sys_prompt), LLMMessage("user", user_prompt)],
            temperature=0.15,
        )
        parsed = extract_json_payload(raw)
        if isinstance(parsed, dict) and parsed.get("summary"):
            cmds = parsed.get("install_commands")
            clean_cmds = (
                [str(c).strip() for c in cmds if str(c).strip()][:6]
                if isinstance(cmds, list)
                else []
            )
            plan = {
                "summary": str(parsed.get("summary", "")).strip(),
                "install_commands": clean_cmds,
                "recommended_command": str(
                    parsed.get("recommended_command") or payload.command
                ).strip(),
                "notes": str(parsed.get("notes", "")).strip(),
                "used_ai": True,
            }
    except Exception:
        plan = None

    if plan is None:
        recipe = KNOWN_INSTALL_RECIPES.get(binary.lower())
        if recipe:
            plan = {**recipe, "used_ai": False}
        elif probe["ok"]:
            plan = {
                "summary": f"`{binary}` 已存在于 {probe['resolved_path']}，可直接启动或检查参数。",
                "install_commands": [f"{binary} --help"],
                "recommended_command": payload.command.strip(),
                "notes": "若启动报错，可将终端输出粘贴到下方再次让 AI 诊断。",
                "used_ai": False,
            }
        else:
            fallback_cmds = (
                [f"brew search {binary}", f"npm search {binary}"]
                if "brew" in managers and "npm" in managers
                else [f"command -v {binary} || echo '请确认包名并配置 AI 模型以自动生成安装方案'"]
            )
            plan = {
                "summary": (
                    f"未检测到 `{binary}`，且当前未配置可用 AI API/CLI 进行在线诊断。"
                    "请先在上方配置任意可用模型后再次点击「AI 安装与调试」。"
                ),
                "install_commands": fallback_cmds,
                "recommended_command": payload.command.strip(),
                "notes": (
                    "配置 DeepSeek/OpenAI API Key 或启用已安装的本机 CLI 后，"
                    "AI 可自动规划任意工具的安装与调试命令。"
                ),
                "used_ai": False,
            }

    script = " && ".join(plan["install_commands"]) if plan["install_commands"] else ""
    return {
        "probe": probe,
        "summary": plan["summary"],
        "install_commands": plan["install_commands"],
        "recommended_command": plan["recommended_command"],
        "notes": plan["notes"],
        "script": script,
        "used_ai": plan.get("used_ai", False),
    }


@router.websocket("/ws/terminal")
async def ws_terminal(
    websocket: WebSocket,
    course_id: str | None = Query(default=None),
) -> None:
    if not await websocket.app.state.ws_tickets.accept(websocket, "terminal"):
        return

    if not _HAS_POSIX_PTY:
        await websocket.send_json(
            {
                "type": "output",
                "data": (
                    "\r\n[Organon] 当前平台（Windows）暂不支持内置 POSIX PTY 终端，"
                    "请使用 Direct API 或本机系统终端运行 CLI 工具。\r\n"
                ),
            }
        )
        await websocket.close(code=1000)
        return

    cfg = websocket.app.state.config
    event_bus = getattr(websocket.app.state, "event_bus", None)

    # Default terminal directory is always the client's local file storage root
    cwd = resolve_terminal_root(websocket.app)

    shell = os.environ.get("SHELL", "/bin/zsh")
    if not Path(shell).exists():
        shell = "/bin/sh"

    env = os.environ.copy()
    env.update(TERM="xterm-256color", COLORTERM="truecolor",
               ORGANON_API_URL=f"http://{cfg.host}:{cfg.port}")
    if course_id:
        env["ORGANON_COURSE_ID"] = course_id

    def _attach_ctty() -> None:
        os.setsid()
        try:
            fcntl.ioctl(0, termios.TIOCSCTTY, 0)
        except OSError:
            pass

    loop = asyncio.get_running_loop()
    master_fd, slave_fd = pty.openpty()
    try:
        _set_winsize(master_fd, 24, 90)
        os.set_blocking(master_fd, False)
        proc = subprocess.Popen(
            [shell, "-i"], stdin=slave_fd, stdout=slave_fd, stderr=slave_fd,
            cwd=str(cwd), env=env, preexec_fn=_attach_ctty,
        )
    except BaseException:
        os.close(master_fd)
        raise
    finally:
        os.close(slave_fd)

    session = ActiveTerminalSession(master_fd=master_fd, shell_pid=proc.pid)
    websocket.app.state.active_terminal = session

    async def wait_ready(*, write: bool = False) -> None:
        ready = asyncio.Event()
        add = loop.add_writer if write else loop.add_reader
        remove = loop.remove_writer if write else loop.remove_reader
        add(master_fd, ready.set)
        try:
            await ready.wait()
        finally:
            remove(master_fd)

    async def pump_pty_to_ws() -> None:
        decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
        # Read on demand. The PTY buffer applies backpressure while the socket is slow.
        while True:
            try:
                chunk = os.read(master_fd, 4096)
            except BlockingIOError:
                await wait_ready()
                continue
            except OSError:  # Some systems return EIO when the slave closes.
                chunk = b""
            text = decoder.decode(chunk, final=not chunk)
            if text:
                await websocket.send_text(text)
            if not chunk:
                return

    async def pump_ws_to_pty() -> None:
        while True:
            msg = await websocket.receive_text()
            if msg.startswith("{"):
                try:
                    parsed = json.loads(msg)
                    if isinstance(parsed, dict) and parsed.get("type") == "resize":
                        _set_winsize(
                            master_fd, int(parsed.get("rows", 24)), int(parsed.get("cols", 80))
                        )
                        continue
                    if isinstance(parsed, dict) and parsed.get("type") == "input":
                        msg = str(parsed.get("data", ""))
                except json.JSONDecodeError:
                    pass
            remaining = memoryview(msg.encode("utf-8"))
            while remaining:
                try:
                    remaining = remaining[os.write(master_fd, remaining):]
                except BlockingIOError:
                    await wait_ready(write=True)

    async def monitor_foreground_process() -> None:
        last_state = None
        while True:
            cur = inspect_pty_foreground(master_fd, proc.pid)
            if cur != last_state and event_bus is not None:
                last_state = cur
                await event_bus.broadcast(
                    "terminal_status",
                    {"connected": True, "busy": cur[0], "process": cur[1]},
                )
            await asyncio.sleep(0.45)

    tasks = [
        asyncio.create_task(pump_pty_to_ws()),
        asyncio.create_task(pump_ws_to_pty()),
        asyncio.create_task(monitor_foreground_process()),
    ]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
    except (WebSocketDisconnect, OSError):
        pass
    finally:
        with anyio.CancelScope(shield=True):
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            os.close(master_fd)
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid, signal.SIGHUP)
                except (ProcessLookupError, PermissionError):
                    proc.terminate()
                try:
                    await asyncio.to_thread(proc.wait, timeout=1.5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    await asyncio.to_thread(proc.wait)
            if getattr(websocket.app.state, "active_terminal", None) is session:
                websocket.app.state.active_terminal = None
                if event_bus is not None:
                    await event_bus.broadcast(
                        "terminal_status", {"connected": False, "busy": False, "process": ""}
                    )
            try:
                await websocket.close()
            except (WebSocketDisconnect, RuntimeError, OSError):
                pass
