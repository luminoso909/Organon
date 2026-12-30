"""Step 5 & 6 tests: ideas anchors, chat streaming, UI control bridge, disk sync, PTY terminal."""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from organon.main import create_app
from organon.models.settings import AppSettings
from organon.providers.llm import BaseLLMProvider, LLMMessage
from organon.storage.course_fs import atomic_write_json, read_json
from organon.storage.watcher import sync_chapter_file_to_db


class FakeChatLLM(BaseLLMProvider):
    async def stream(
        self, messages: list[LLMMessage], temperature: float = 0.4
    ) -> AsyncIterator[str]:
        yield "关于你引用的部分，参见 [[ref:ch1:b1|核心定理]]，关键在于正交基保持内积不变。"


def test_ideas_crud_and_chat_excerpt_rules(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, enable_watcher=False)
    client = TestClient(app)

    course = client.post("/api/courses", json={"title": "Probability"}).json()
    cid = course["id"]

    # Document-anchored idea preserves anchor coordinates
    anchor = {
        "chapter_id": "ch1",
        "block_id": "blk1",
        "exact_quote": "Central Limit Theorem",
        "prefix": "By the ",
        "suffix": ", normalized sums",
        "start_offset": 7,
        "end_offset": 28,
    }
    doc_idea = client.post(
        f"/api/courses/{cid}/ideas",
        json={
            "source_type": "document",
            "chapter_id": "ch1",
            "block_id": "blk1",
            "anchor": anchor,
            "quote_text": "Central Limit Theorem",
            "content_md": "注意这里要求方差有限 $\\sigma^2 < \\infty$。",
        },
    ).json()
    assert doc_idea["anchor"]["block_id"] == "blk1"

    # Chat excerpt must NOT retain dialog location anchor
    chat_idea = client.post(
        f"/api/courses/{cid}/ideas",
        json={
            "source_type": "chat",
            "chapter_id": "should-be-cleared",
            "anchor": {"foo": "bar"},
            "quote_text": "Lindeberg condition generalizes CLT.",
            "content_md": "AI 回复摘录",
        },
    ).json()
    assert chat_idea["anchor"] is None
    assert chat_idea["chapter_id"] is None

    # Update & check disk persistence
    updated = client.patch(
        f"/api/ideas/{doc_idea['id']}",
        json={"content_md": "已补充特征函数证明直觉"},
    ).json()
    assert "特征函数" in updated["content_md"]

    disk_ideas = read_json(tmp_path / "courses" / course["slug"] / "ideas" / "ideas.json")
    assert len(disk_ideas) == 2

    deleted = client.delete(f"/api/ideas/{chat_idea['id']}")
    assert deleted.status_code == 200
    assert len(client.get(f"/api/courses/{cid}/ideas").json()) == 1


@pytest.mark.asyncio
async def test_chat_service_reference_backlink(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, enable_watcher=False)
    course = app.state.course_service.create_course(title="Linear Algebra")
    events = [
        evt
        async for evt in app.state.chat_service.stream_reply(
            settings=AppSettings(),
            messages=[{"role": "user", "content": "解释下为什么正交矩阵保范数？"}],
            course_id=course["id"],
            references=[
                {
                    "chapter_id": "ch1",
                    "chapter_title": "第 1 章",
                    "block_id": "b1",
                    "quote_text": "Q^T Q = I",
                }
            ],
            use_kb=False,
            llm_override=FakeChatLLM(),
        )
    ]
    text = "".join(d["delta"] for name, d in events if name == "delta")
    assert "[[ref:ch1:b1|核心定理]]" in text


def test_ui_command_broadcast_and_disk_chapter_sync(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, enable_watcher=False)
    client = TestClient(app)

    # Test WS /ws/events + POST /api/ui/command
    with client.websocket_connect("/ws/events") as ws:
        resp = client.post(
            "/api/ui/command",
            json={"action": "highlight_block", "payload": {"chapter_id": "c1", "block_id": "b2"}},
        )
        assert resp.status_code == 200
        assert resp.json()["delivered"] == 1
        msg = ws.receive_json()
        assert msg["type"] == "ui_command"
        assert msg["payload"]["action"] == "highlight_block"

    # Test external CLI file edit syncing chapter JSON back to SQLite
    course = app.state.course_service.create_course(title="CLI Sync Test")
    with app.state.db.session() as conn:
        conn.execute(
            """
            INSERT INTO chapters(
                id, course_id, chapter_number, title, summary_md, status, updated_at
            )
            VALUES ('ch_cli', ?, 1, 'Original', '', 'ready', '2026-12-30')
            """,
            (course["id"],),
        )
    ch_path = tmp_path / "courses" / course["slug"] / "chapters" / "01_original.json"
    atomic_write_json(
        ch_path,
        {
            "id": "ch_cli",
            "title": "Edited by CLI",
            "blocks": [
                {
                    "id": "b_cli",
                    "block_type": "markdown",
                    "content": "Updated from terminal!",
                    "meta": {"title": "CLI Block"},
                }
            ],
        },
    )
    synced_id = sync_chapter_file_to_db(app.state.db, ch_path)
    assert synced_id == "ch_cli"
    detail = app.state.chapter_service.get_chapter_detail("ch_cli")
    assert detail is not None
    assert detail["title"] == "Edited by CLI"
    assert detail["blocks"][0]["content"] == "Updated from terminal!"


def test_pty_terminal_websocket_echo(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, enable_watcher=False)
    client = TestClient(app)
    with client.websocket_connect("/ws/terminal") as ws:
        ws.send_json({"type": "resize", "cols": 80, "rows": 24})
        ws.send_json({"type": "input", "data": "echo ORGANON_PTY_OK\n"})
        collected = ""
        for _ in range(15):
            chunk = ws.receive_text()
            collected += chunk
            if "ORGANON_PTY_OK" in collected:
                break
        assert "ORGANON_PTY_OK" in collected
