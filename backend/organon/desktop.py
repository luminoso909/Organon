"""Native macOS desktop launcher for Organon using pywebview (WKWebView)."""

from __future__ import annotations

import atexit
import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import uvicorn

from organon.config import AppConfig
from organon.main import create_app

_DEFAULT_EXTRA_PATHS = (
    str(Path.home() / ".local" / "bin"),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
)


def inherit_login_shell_path() -> str:
    """Populate PATH from the user's login shell so Finder-launched .app finds CLI tools."""
    parts: list[str] = []
    if sys.platform == "darwin":
        shell = os.environ.get("SHELL") or "/bin/zsh"
        try:
            proc = subprocess.run(
                [shell, "-lc", 'printf "%s" "$PATH"'],
                capture_output=True,
                text=True,
                timeout=3.0,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                parts.extend(p for p in proc.stdout.strip().split(":") if p)
        except Exception:
            pass

    existing = os.environ.get("PATH", "")
    if existing:
        parts.extend(p for p in existing.split(os.pathsep) if p)
    if sys.platform == "darwin":
        parts.extend(_DEFAULT_EXTRA_PATHS)

    deduped: list[str] = []
    seen: set[str] = set()
    for p in parts:
        if p and p not in seen:
            seen.add(p)
            deduped.append(p)
    merged = os.pathsep.join(deduped)
    os.environ["PATH"] = merged
    return merged


def is_organon_running(host: str, port: int, timeout: float = 0.6) -> bool:
    """Return True if a healthy Organon backend is already serving on host:port."""
    try:
        resp = httpx.get(f"http://{host}:{port}/api/about", timeout=timeout)
        if resp.status_code != 200:
            return False
        payload = resp.json()
        return isinstance(payload, dict) and payload.get("name") == "Organon"
    except Exception:
        return False


def pick_desktop_port(host: str, preferred_port: int) -> tuple[int, bool]:
    """Choose a port for the desktop app.

    Returns ``(port, reuse_existing)``. Reuses an already-running Organon backend on
    ``preferred_port`` when present; otherwise binds ``preferred_port`` if free, or falls
    back to an OS-assigned free port.
    """
    if preferred_port > 0 and is_organon_running(host, preferred_port):
        return preferred_port, True

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((host, preferred_port))
            return int(sock.getsockname()[1]), False
        except OSError:
            pass

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((host, 0))
        return int(sock.getsockname()[1]), False


class EmbeddedOrganonServer:
    """Runs Organon's FastAPI app on a background thread with clean shutdown."""

    def __init__(self, host: str, port: int, data_dir: Path | None = None) -> None:
        self.host = host
        self.port = port
        self.data_dir = data_dir
        self._server: uvicorn.Server | None = None
        self._thread: threading.Thread | None = None
        self._error: BaseException | None = None

    def start(self, wait_timeout: float = 12.0) -> None:
        prev_host = os.environ.get("ORGANON_HOST")
        prev_port = os.environ.get("ORGANON_PORT")
        os.environ["ORGANON_HOST"] = self.host
        os.environ["ORGANON_PORT"] = str(self.port)
        try:
            app = create_app(data_dir=self.data_dir, enable_watcher=True)
        finally:
            if prev_host is None:
                os.environ.pop("ORGANON_HOST", None)
            else:
                os.environ["ORGANON_HOST"] = prev_host
            if prev_port is None:
                os.environ.pop("ORGANON_PORT", None)
            else:
                os.environ["ORGANON_PORT"] = prev_port

        config = uvicorn.Config(
            app,
            host=self.host,
            port=self.port,
            log_level="warning",
            access_log=False,
        )
        server = uvicorn.Server(config)
        # Uvicorn cannot install OS signal handlers from a worker thread
        server.install_signal_handlers = lambda: None  # type: ignore[method-assign]
        self._server = server

        def _serve() -> None:
            try:
                server.run()
            except BaseException as exc:  # pragma: no cover
                self._error = exc

        thread = threading.Thread(target=_serve, name="organon-uvicorn", daemon=True)
        self._thread = thread
        thread.start()

        deadline = time.monotonic() + wait_timeout
        while time.monotonic() < deadline:
            if self._error is not None:
                raise RuntimeError(f"Organon 后端启动失败：{self._error}") from self._error
            if is_organon_running(self.host, self.port, timeout=0.4):
                return
            time.sleep(0.1)

        self.stop()
        raise RuntimeError(
            f"Organon 后端在 {wait_timeout:.0f} 秒内未就绪（http://{self.host}:{self.port}）"
        )

    def stop(self, join_timeout: float = 4.0) -> None:
        if self._server is not None:
            self._server.should_exit = True
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=join_timeout)


def _configure_webview_settings(webview_mod: Any) -> None:
    webview_mod.settings["ALLOW_DOWNLOADS"] = True
    webview_mod.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
    webview_mod.settings["SHOW_DEFAULT_MENUS"] = True


def run() -> None:
    """Entry point for `organon-desktop` native window launcher."""
    inherit_login_shell_path()
    cfg = AppConfig.from_env()

    if not (cfg.static_dir / "index.html").is_file():
        raise SystemExit(
            "未找到前端构建产物 backend/organon/static/index.html，"
            "请先运行：npm --prefix frontend run build"
        )

    try:
        import webview
    except ImportError as exc:
        raise SystemExit(
            "未安装桌面运行时 pywebview，请先运行：uv sync --extra desktop"
        ) from exc

    host = cfg.host
    port, reuse_existing = pick_desktop_port(host, cfg.port)

    embedded: EmbeddedOrganonServer | None = None
    if not reuse_existing:
        embedded = EmbeddedOrganonServer(host=host, port=port)
        embedded.start()
        atexit.register(embedded.stop)

    storage_dir = cfg.data_dir / "webview_storage"
    storage_dir.mkdir(parents=True, exist_ok=True)
    _configure_webview_settings(webview)

    url = f"http://{host}:{port}"
    window = webview.create_window(
        title="Organon",
        url=url,
        width=1380,
        height=880,
        min_size=(900, 600),
        resizable=True,
        text_select=True,
        zoomable=True,
        background_color="#FAFAFB",
    )
    if window is not None and embedded is not None:
        window.events.closing += lambda: embedded.stop()

    debug = os.environ.get("ORGANON_DESKTOP_DEBUG", "").strip().lower() in {"1", "true", "yes"}
    try:
        webview.start(
            private_mode=False,
            storage_path=str(storage_dir),
            debug=debug,
        )
    finally:
        if embedded is not None:
            embedded.stop()


if __name__ == "__main__":
    run()
