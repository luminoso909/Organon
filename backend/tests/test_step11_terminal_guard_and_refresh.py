"""Step 11 tests: manual chapter disk refresh (mid-write tolerant) & single-terminal busy lock."""

from __future__ import annotations

import os
import stat
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from organon.main import create_app
from organon.storage.course_fs import CourseFS, atomic_write_json
from organon.ws import terminal as terminal_ws


def test_manual_chapter_refresh_syncs_disk_and_handles_mid_write(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, enable_watcher=False)
    with TestClient(app) as client:
        course = client.post("/api/courses", json={"title": "线性代数", "brief": "测试"}).json()
        cid = course["id"]
        with app.state.db.session() as conn:
            conn.execute(
                """
                INSERT INTO chapters(
                    id, course_id, chapter_number, title, summary_md, status, updated_at
                )
                VALUES ('ch_ref', ?, 2, '基变换与分块', '概述', 'planned', '2026-12-30')
                """,
                (cid,),
            )

        # 1. Refresh before disk file exists -> clean non-error response
        r0 = client.post("/api/chapters/ch_ref/refresh")
        assert r0.status_code == 200
        assert r0.json()["synced_from_disk"] is False
        assert r0.json()["block_count"] == 0

        # 2. Simulate CLI writing partial/incomplete JSON mid-generation -> graceful warning, no 500
        course_fs: CourseFS = app.state.course_fs
        ch_dir = course_fs.chapter_dir(course["slug"], 2, "ch_ref")
        ch_dir.mkdir(parents=True, exist_ok=True)
        ch_json = ch_dir / "chapter.json"
        ch_json.write_text('{"id": "ch_ref", "blocks": [', encoding="utf-8")

        r1 = client.post("/api/chapters/ch_ref/refresh")
        assert r1.status_code == 200
        assert r1.json()["writing_in_progress"] is True
        assert r1.json()["synced_from_disk"] is False

        # 3. Simulate CLI completing write with 2 blocks -> refresh syncs DB and returns fresh data
        atomic_write_json(
            ch_json,
            {
                "id": "ch_ref",
                "course_id": cid,
                "chapter_number": 2,
                "title": "基变换与分块",
                "status": "ready",
                "blocks": [
                    {
                        "id": "blk_a",
                        "block_type": "markdown",
                        "short_title": "基变换公式",
                        "summary": "推导 B = P^-1 A P。",
                        "content": "## 基变换\n\n$B = P^{-1} A P$",
                    },
                    {
                        "id": "blk_b",
                        "block_type": "code",
                        "short_title": "Schur 补验证",
                        "summary": "NumPy 数值验证。",
                        "content": "import numpy as np\nprint(np.eye(3))",
                    },
                ],
            },
        )
        r2 = client.post("/api/chapters/ch_ref/refresh")
        assert r2.status_code == 200
        d2 = r2.json()
        assert d2["synced_from_disk"] is True
        assert d2["block_count"] == 2
        assert d2["chapter"]["blocks"][0]["short_title"] == "基变换公式"


def test_terminal_status_endpoint_and_busy_lock_blocks_cli_dispatch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bin_dir = tmp_path / "fake_bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    agy_bin = bin_dir / "agy"
    agy_bin.write_text("#!/bin/sh\necho ok\n", encoding="utf-8")
    agy_bin.chmod(agy_bin.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ.get('PATH', '')}")

    app = create_app(data_dir=tmp_path, enable_watcher=False)
    with TestClient(app) as client:
        # Initially no active terminal -> idle
        st0 = client.get("/api/terminal/status")
        assert st0.status_code == 200
        d0 = st0.json()
        assert (d0["connected"], d0["busy"], d0["process"]) == (False, False, "")
        assert d0["default_cwd"] == str(tmp_path.resolve())

        disconnected = client.post(
            "/api/cli/prepare-task", json={"task_kind": "outline", "course_id": "absent"}
        )
        assert disconnected.status_code == 409 and "连接" in disconnected.json()["detail"]

        # Simulate active terminal currently running `agy` in foreground
        app.state.active_terminal = terminal_ws.ActiveTerminalSession(master_fd=999, shell_pid=100)
        monkeypatch.setattr(
            terminal_ws, "inspect_pty_foreground", lambda _fd, _pid: (True, "agy")
        )

        st1 = client.get("/api/terminal/status")
        assert st1.status_code == 200
        d1 = st1.json()
        assert (d1["connected"], d1["busy"], d1["process"]) == (True, True, "agy")

        course = client.post("/api/courses", json={"title": "线性代数", "brief": "测试"}).json()
        blocked = client.post(
            "/api/cli/prepare-task",
            json={"task_kind": "outline", "course_id": course["id"]},
        )
        assert blocked.status_code == 409
        assert "agy" in blocked.json()["detail"]

        # Once process ends (idle), dispatch succeeds again
        monkeypatch.setattr(
            terminal_ws, "inspect_pty_foreground", lambda _fd, _pid: (False, "")
        )
        ok = client.post(
            "/api/cli/prepare-task",
            json={"task_kind": "outline", "course_id": course["id"]},
        )
        assert ok.status_code == 200


        custom = bin_dir / "custom-ai"
        custom.write_bytes(agy_bin.read_bytes())
        custom.chmod(0o700)
        models = client.get("/api/settings").json()["settings"]["models"]
        models["bindings"].update(
            active_cli="agy", use_role_overrides=True, prefer_cli_for_heavy_tasks=True,
            preferred_cli="custom-ai",
        )
        assert client.patch("/api/settings", json={"models": models}).is_success
        payload = {"task_kind": "outline", "course_id": course["id"]}
        assert client.post("/api/cli/prepare-task", json=payload).json()["cli"] == "custom-ai"
        payload["cli_override"] = "custom-ai"
        assert client.post("/api/cli/prepare-task", json=payload).is_success
