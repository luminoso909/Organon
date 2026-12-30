"""Step 10 tests: unified active model, headless CLI streaming & terminal PTY bridge."""

from __future__ import annotations

import asyncio
import json
import os
import stat
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from organon.main import create_app
from organon.models.settings import AppSettings
from organon.providers.llm import (
    DirectAPIProvider,
    LLMMessage,
    NativeCLIAgentProvider,
    resolve_llm_provider,
)
from organon.storage.course_fs import CourseFS, atomic_write_json
from organon.storage.watcher import sync_chapter_file_to_db, sync_course_file_to_db


def _make_fake_cli(bin_dir: Path, name: str, script_body: str) -> Path:
    bin_dir.mkdir(parents=True, exist_ok=True)
    path = bin_dir / name
    path.write_text(script_body, encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return path


def test_unified_model_resolution_without_api_key_for_cli(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    settings = AppSettings()
    settings.models.bindings.active_engine = "cli"
    settings.models.bindings.active_cli = "agy"
    settings.models.bindings.cli_execution_mode = "headless"
    settings.models.bindings.use_role_overrides = False

    # Must resolve to standalone CLI without demanding any API key
    prov_ch = resolve_llm_provider(settings, role="chapter")
    prov_out = resolve_llm_provider(settings, role="outline")
    prov_chat = resolve_llm_provider(settings, role="chat")
    assert isinstance(prov_ch, NativeCLIAgentProvider)
    assert prov_ch.cli_command == "agy"
    assert prov_ch.fallback is None
    assert isinstance(prov_out, NativeCLIAgentProvider)
    assert isinstance(prov_chat, NativeCLIAgentProvider)

    # Enabling chat_override_api keeps CLI for chapter/outline while using Direct API for chat
    settings.models.bindings.chat_override_api = True
    settings.models.providers[0].api_key = "sk-fake-local-key"
    assert isinstance(resolve_llm_provider(settings, role="chapter"), NativeCLIAgentProvider)
    chat_prov = resolve_llm_provider(settings, role="chat")
    assert isinstance(chat_prov, DirectAPIProvider)


@pytest.mark.asyncio
async def test_headless_cli_complete_and_stream_with_fake_binaries(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bin_dir = tmp_path / "fake_bin"
    _make_fake_cli(
        bin_dir,
        "agy",
        "#!/bin/sh\necho 'AGY_CHUNK_1'\necho 'AGY_CHUNK_2'\n",
    )
    _make_fake_cli(
        bin_dir,
        "codex",
        "#!/usr/bin/env python3\n"
        "import sys\n"
        "args = sys.argv[1:]\n"
        "if '--output-last-message' in args:\n"
        "    out_p = args[args.index('--output-last-message') + 1]\n"
        "    with open(out_p, 'w', encoding='utf-8') as f:\n"
        "        f.write('CODEX_CLEAN_RESULT')\n"
        "print('noisy progress log')\n",
    )
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ.get('PATH', '')}")

    agy_prov = NativeCLIAgentProvider("agy", fallback=None)
    comp = await agy_prov.complete([LLMMessage("user", "hello")])
    assert "AGY_CHUNK_1" in comp

    streamed: list[str] = []
    async for delta in agy_prov.stream([LLMMessage("user", "hello")]):
        streamed.append(delta)
    assert "AGY_CHUNK_1" in "".join(streamed)
    assert "AGY_CHUNK_2" in "".join(streamed)

    # Codex uses --output-last-message so progress logs never leak into output
    codex_prov = NativeCLIAgentProvider("codex", fallback=None)
    codex_out = await codex_prov.complete([LLMMessage("user", "hello")])
    assert codex_out == "CODEX_CLEAN_RESULT"


def test_prepare_cli_terminal_task_and_watcher_hot_sync(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bin_dir = tmp_path / "fake_bin"
    _make_fake_cli(bin_dir, "agy", "#!/bin/sh\necho ok\n")
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ.get('PATH', '')}")

    app = create_app(data_dir=tmp_path, enable_watcher=False)
    with TestClient(app) as client:
        monkeypatch.setattr(
            "organon.routers.cli_tasks.get_terminal_runtime_status",
            lambda app: {"connected": True, "busy": False},
        )
        # 1. Persist unified active model = CLI agy + terminal execution mode
        cur = client.get("/api/settings").json()["settings"]["models"]
        cur["bindings"]["active_engine"] = "cli"
        cur["bindings"]["active_cli"] = "agy"
        cur["bindings"]["cli_execution_mode"] = "terminal"
        patch_res = client.patch("/api/settings", json={"models": cur})
        assert patch_res.status_code == 200
        saved_bindings = patch_res.json()["settings"]["models"]["bindings"]
        assert saved_bindings["active_engine"] == "cli"
        assert saved_bindings["active_cli"] == "agy"
        assert saved_bindings["cli_execution_mode"] == "terminal"

        # 2. Create course & prepare outline + chapter + questions terminal tasks
        course = client.post(
            "/api/courses", json={"title": "数值分析", "brief": "矩阵计算与误差分析"}
        ).json()
        cid = course["id"]

        outline_task = client.post(
            "/api/cli/prepare-task",
            json={
                "task_kind": "outline",
                "course_id": cid,
                "params": {"instruction": "拆成 4 章"},
            },
        )
        assert outline_task.status_code == 200
        o_data = outline_task.json()
        assert o_data["cli"] == "agy"
        assert "agy -i" in o_data["shell_command"]
        assert Path(o_data["task_file"]).is_file()

        # Simulate CLI writing course.json with planned chapters -> sync_course_file_to_db
        course_fs: CourseFS = app.state.course_fs
        course_json_path = course_fs.course_dir(course["slug"]) / "course.json"
        c_payload = json.loads(course_json_path.read_text(encoding="utf-8"))
        c_payload["overview_md"] = "# 数值分析总览"
        c_payload["chapters"] = [
            {
                "id": "ch01cli",
                "course_id": cid,
                "chapter_number": 1,
                "title": "浮点误差与条件数",
                "summary_md": "掌握机器精度、病态问题与向后稳定性。",
                "status": "planned",
            }
        ]
        atomic_write_json(course_json_path, c_payload)
        assert sync_course_file_to_db(app.state.db, course_json_path) == cid

        refreshed = client.get(f"/api/courses/{cid}").json()
        assert len(refreshed["chapters"]) == 1
        assert refreshed["chapters"][0]["id"] == "ch01cli"

        # Prepare chapter generation terminal task
        ch_task = client.post(
            "/api/cli/prepare-task",
            json={"task_kind": "chapter", "course_id": cid, "chapter_id": "ch01cli"},
        )
        assert ch_task.status_code == 200
        assert Path(ch_task.json()["task_file"]).is_file()

        # Simulate CLI writing chapter.json with interactive HTML + quiz_preset
        ch_dir = course_fs.chapter_dir(course["slug"], 1, "ch01cli")
        ch_json = ch_dir / "chapter.json"
        atomic_write_json(
            ch_json,
            {
                "id": "ch01cli",
                "course_id": cid,
                "chapter_number": 1,
                "title": "浮点误差与条件数",
                "status": "ready",
                "quiz_preset": {
                    "difficulty": "expert",
                    "count": 10,
                    "question_types": ["problem", "interactive"],
                    "rationale": "适合数值实验与病态反例",
                },
                "blocks": [
                    {
                        "id": "blk1",
                        "block_type": "markdown",
                        "short_title": "条件数第一性原理",
                        "summary": "定义绝对与相对条件数。",
                        "content": "## 条件数\n\n$\\kappa(A) = \\|A\\|\\|A^{-1}\\|$",
                    },
                    {
                        "id": "blk2",
                        "block_type": "interactive",
                        "short_title": "病态矩阵扰动实验",
                        "summary": "拖动扰动幅度观察解的放大效应。",
                        "content": (
                            "```html\n<!doctype html><html><body>Demo</body></html>\n```"
                            "\n### 尾部冗余"
                        ),
                    },
                ],
            },
        )
        assert sync_chapter_file_to_db(app.state.db, ch_json, course_fs=course_fs) == "ch01cli"

        ch_detail = client.get("/api/chapters/ch01cli").json()
        assert ch_detail["status"] == "ready"
        assert ch_detail["quiz_preset"]["difficulty"] == "expert"
        assert len(ch_detail["blocks"]) == 2
        # Verify interactive HTML was sanitized AND saved inside chapter's own html/ dir
        inter_blk = ch_detail["blocks"][1]
        assert "### 尾部冗余" not in inter_blk["content"]
        assert (ch_dir / "html" / inter_blk["meta"]["html_filename"]).is_file()

        # Prepare questions terminal task
        q_task = client.post(
            "/api/cli/prepare-task",
            json={
                "task_kind": "questions",
                "course_id": cid,
                "chapter_id": "ch01cli",
                "params": {
                    "difficulty": "hard",
                    "count": 6,
                    "question_types": ["problem", "interactive"],
                },
            },
        )
        assert q_task.status_code == 200
        q_task_text = Path(q_task.json()["task_file"]).read_text(encoding="utf-8")
        assert "round_number = 1" in q_task_text
        assert "Python 验算" in q_task_text


@pytest.mark.asyncio
async def test_cli_drains_stderr_and_reaps_cancelled_processes(tmp_path: Path) -> None:
    cli = _make_fake_cli(
        tmp_path, "testcli",
        f"#!{sys.executable}\nimport os\nos.write(2, b'x' * 500000)\nprint('正常')\n",
    )
    llm = NativeCLIAgentProvider("testcli", binary_path=str(cli), timeout_seconds=3)
    assert "".join([s async for s in llm.stream([])]).strip() == "正常"
    marker = tmp_path / "pid"
    cli.write_text(
        f"#!{sys.executable}\nimport os,time\n"
        f"with open({str(marker)!r}, 'w') as f: f.write(str(os.getpid()))\n"
        "print('first', flush=True)\ntime.sleep(20)\n"
    )
    for action in ("close", "cancel", "timeout", "complete"):
        llm.timeout_seconds = 0.4 if action in ("timeout", "complete") else 3
        if action == "complete":
            with pytest.raises(RuntimeError, match="超时"):
                await llm.complete([])
        else:
            stream = llm.stream([])
            assert (await anext(stream)).strip() == "first"
            if action == "close":
                await stream.aclose()
            elif action == "cancel":
                task = asyncio.create_task(anext(stream))
                await asyncio.sleep(0)
                task.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await task
            else:
                with pytest.raises(RuntimeError, match="超时"):
                    await anext(stream)
        with pytest.raises(ProcessLookupError):
            os.kill(int(marker.read_text()), 0)
        marker.unlink()


def test_missing_or_disabled_provider_never_routes_elsewhere() -> None:
    settings = AppSettings()
    settings.models.providers[0].api_key = "local-test"
    settings.models.bindings.active_provider_id = "removed"
    with pytest.raises(RuntimeError, match="removed"):
        resolve_llm_provider(settings, "chapter")
    settings.models.bindings.active_provider_id = "deepseek"
    settings.models.providers[0].enabled = False
    with pytest.raises(RuntimeError, match="禁用"):
        resolve_llm_provider(settings, "chapter")
    settings.models.providers.clear()
    with pytest.raises(RuntimeError, match="不存在"):
        resolve_llm_provider(settings, "chat")


@pytest.mark.asyncio
async def test_stream_rejects_partial_failure(tmp_path: Path) -> None:
    cli = _make_fake_cli(tmp_path, "partial", "#!/bin/sh\necho partial\nexit 1\n")
    llm = NativeCLIAgentProvider("partial", binary_path=str(cli))
    stream = llm.stream([])
    assert "partial" in await anext(stream)
    with pytest.raises(RuntimeError, match="失败"):
        await anext(stream)
