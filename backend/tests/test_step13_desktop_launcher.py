"""Desktop launcher tests: PATH inheritance, port selection, webview settings & env isolation."""

from __future__ import annotations

import os
from pathlib import Path
from types import SimpleNamespace

import organon.desktop as desktop


def test_inherit_login_shell_path_includes_standard_local_bins() -> None:
    merged = desktop.inherit_login_shell_path()
    parts = merged.split(":")
    assert "/opt/homebrew/bin" in parts
    assert str(Path.home() / ".local" / "bin") in parts


def test_pick_desktop_port_reuses_healthy_instance(monkeypatch) -> None:
    monkeypatch.setattr(desktop, "is_organon_running", lambda host, port, timeout=0.6: port == 8765)
    port, reused = desktop.pick_desktop_port("127.0.0.1", 8765)
    assert port == 8765
    assert reused is True


def test_webview_settings_enable_downloads_and_external_links() -> None:
    fake_webview = SimpleNamespace(settings={})
    desktop._configure_webview_settings(fake_webview)
    assert fake_webview.settings["ALLOW_DOWNLOADS"] is True
    assert fake_webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] is True
    assert fake_webview.settings["SHOW_DEFAULT_MENUS"] is True


def test_embedded_server_restores_env_and_cleanly_stops(tmp_path: Path, monkeypatch) -> None:
    prev_port = os.environ.get("ORGANON_PORT")
    started = {"ran": False, "exited": False}

    class FakeUvicornServer:
        def __init__(self, config) -> None:
            self.config = config
            self.should_exit = False
            self.install_signal_handlers = lambda: None

        def run(self) -> None:
            started["ran"] = True
            while not self.should_exit:
                pass
            started["exited"] = True

    monkeypatch.setattr(desktop.uvicorn, "Server", FakeUvicornServer)
    monkeypatch.setattr(desktop, "is_organon_running", lambda host, port, timeout=0.4: True)

    srv = desktop.EmbeddedOrganonServer(host="127.0.0.1", port=9876, data_dir=tmp_path)
    srv.start(wait_timeout=2.0)
    try:
        # Environment variables must not leak out of EmbeddedOrganonServer.start()
        assert os.environ.get("ORGANON_PORT") == prev_port
    finally:
        srv.stop(join_timeout=2.0)

    assert started["ran"] is True
    assert started["exited"] is True
