"""Step 4 tests: course isolation, HITL outline, block-by-block persistence, single-block regen."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from organon.db.connection import Database
from organon.db.schema import init_db
from organon.kb.retriever import KBService
from organon.main import create_app
from organon.models.settings import AppSettings
from organon.providers.llm import BaseLLMProvider, LLMMessage
from organon.services.chapter_service import ChapterService
from organon.services.course_service import CourseService
from organon.storage.course_fs import CourseFS, atomic_write_json, read_json
from organon.storage.watcher import sync_chapter_file_to_db


class FakeLLM(BaseLLMProvider):
    async def complete(self, messages: list[LLMMessage], temperature: float = 0.3) -> str:
        sys_text = messages[0].content
        if "课程架构师" in sys_text:
            return json.dumps(
                {
                    "overview_md": "# 线性代数精研\n\n聚焦特征值、谱定理与 SVD。",
                    "chapters": [
                        {
                            "chapter_number": 1,
                            "title": "内积与正交空间",
                            "summary_md": "掌握内积公理、Gram-Schmidt 正交化与投影矩阵。",
                        },
                        {
                            "chapter_number": 2,
                            "title": "谱定理与二次型",
                            "summary_md": "推导实对称矩阵的正交对角化与瑞利商极值。",
                        },
                    ],
                },
                ensure_ascii=False,
            )
        if "大纲编辑" in sys_text:
            return "更新后的第 2 章概述：深入剖析 Hermitian 矩阵谱分解与几何意义。"
        if "教材结构编排器" in sys_text:
            return json.dumps(
                [
                    {"block_type": "markdown", "title": "核心定理", "goal": "阐述谱定理"},
                    {
                        "block_type": "code",
                        "title": "NumPy 验算笔记",
                        "goal": "验证特征分解",
                        "language": "python",
                    },
                    {
                        "block_type": "interactive",
                        "title": "2D 线性变换演示",
                        "goal": "交互展示特征方向",
                    },
                ],
                ensure_ascii=False,
            )
        return "ok"

    async def stream(
        self, messages: list[LLMMessage], temperature: float = 0.4
    ) -> AsyncIterator[str]:
        sys_text = messages[0].content
        user_text = messages[1].content
        if "源代码" in sys_text:
            yield "import numpy as np\n"
            yield "vals, vecs = np.linalg.eigh(np.array([[3, 1], [1, 3]]))\n"
        elif "HTML5" in sys_text:
            yield "<!doctype html><html><body><h1>Interactive</h1></body></html>"
        elif "重写并改进" in user_text:
            yield "## 重写后的核心定理\n\n$A = Q \\Lambda Q^\\top$ 已强化几何直觉。"
        else:
            yield "## 核心定理\n\n实对称矩阵 $A = A^\\top$ 可正交对角化。"


@pytest.mark.asyncio
async def test_course_outline_and_block_streaming_persistence(tmp_path: Path) -> None:
    db = Database(tmp_path / "organon.db")
    init_db(db)
    course_fs = CourseFS(tmp_path / "courses")
    kb = KBService(db, tmp_path / "kb")
    course_svc = CourseService(db, course_fs, kb)
    chapter_svc = ChapterService(db, course_fs, kb, course_svc)
    settings = AppSettings()
    fake_llm = FakeLLM()

    # 1. Create isolated course with tags and difficulty
    course = course_svc.create_course(
        title="线性代数精研",
        brief="重点攻克谱定理与几何直觉",
        tags=["#数学", "矩阵代数", "数学", "  "],
        difficulty="research",
    )
    assert course["tags"] == ["数学", "矩阵代数"]
    assert course["difficulty"] == "research"
    slug = course["slug"]
    assert (tmp_path / "courses" / slug / "course.json").is_file()
    meta_disk = read_json(tmp_path / "courses" / slug / "course.json")
    assert meta_disk["tags"] == ["数学", "矩阵代数"]
    assert meta_disk["difficulty"] == "research"

    updated_tags = course_svc.update_course(
        course["id"],
        {"tags": ["数学", "矩阵代数", "SVD", "深度学习"], "difficulty": "beginner"},
    )
    assert updated_tags is not None
    assert updated_tags["tags"] == ["数学", "矩阵代数", "SVD", "深度学习"]
    assert updated_tags["difficulty"] == "beginner"

    # 2. Generate outline via HITL stream
    events = [
        evt
        async for evt in course_svc.generate_outline_stream(
            course["id"], settings=settings, llm_override=fake_llm
        )
    ]
    assert events[-1][0] == "done"
    generated_course = events[-1][1]["course"]
    assert len(generated_course["chapters"]) == 2

    # 3. Manual edit ch1 + AI regenerate ch2 summary + confirm outline
    ch1_id = generated_course["chapters"][0]["id"]
    ch2_id = generated_course["chapters"][1]["id"]
    edited = course_svc.update_chapter(ch1_id, title="内积空间与正交投影")
    assert edited is not None and edited["title"] == "内积空间与正交投影"

    regen = await course_svc.regenerate_chapter_summary(
        ch2_id, settings=settings, instruction="加强 Hermitian 视角", llm_override=fake_llm
    )
    assert regen is not None and "Hermitian" in regen["summary_md"]

    confirmed = course_svc.confirm_outline(course["id"])
    assert confirmed is not None and confirmed["outline_status"] == "confirmed"

    # 4. Block-by-block streaming generation with immediate disk persistence
    ch_events = [
        evt
        async for evt in chapter_svc.generate_chapter_stream(
            ch1_id, settings=settings, llm_override=fake_llm
        )
    ]
    saved_events = [payload for name, payload in ch_events if name == "block_saved"]
    assert len(saved_events) == 3
    assert [b["block_type"] for b in saved_events] == ["markdown", "code", "interactive"]

    chapter_file = course_fs.find_chapter_file(slug, ch1_id)
    assert chapter_file is not None
    disk_data = read_json(chapter_file)
    assert len(disk_data["blocks"]) == 3
    # Interactive block also persisted into course html/ directory
    html_files = course_fs.list_html_files(slug)
    assert len(html_files) == 1

    # 5. Single-block regeneration preserves all sibling blocks
    first_block_id = saved_events[0]["id"]
    second_block_content = saved_events[1]["content"]
    regen_events = [
        evt
        async for evt in chapter_svc.regenerate_block_stream(
            first_block_id, settings=settings, instruction="强化几何直觉", llm_override=fake_llm
        )
    ]
    assert any(name == "block_saved" for name, _ in regen_events)

    updated_detail = chapter_svc.get_chapter_detail(ch1_id)
    assert updated_detail is not None
    assert "重写后的核心定理" in updated_detail["blocks"][0]["content"]
    assert updated_detail["blocks"][1]["content"] == second_block_content


@pytest.mark.asyncio
@pytest.mark.parametrize("crash", [False, True])
async def test_archive_resume_and_clear(tmp_path, crash):
    app = create_app(tmp_path, enable_watcher=False)
    state = app.state
    client = TestClient(app)
    cid = state.course_service.create_course("resume")["id"]
    settings = AppSettings()
    async for _ in state.course_service.generate_outline_stream(
        cid, settings, llm_override=FakeLLM()
    ):
        pass
    ch = state.course_service.get_course(cid)["chapters"][0]["id"]
    svc = state.chapter_service

    def roundtrip():
        name = client.post(f"/api/courses/{cid}/archive").json()["filename"]
        res = client.post(f"/api/courses/archives/{name}/restore")
        assert res.is_success, res.text
        return svc.get_chapter_detail(ch)["blocks"]

    course = state.course_service.get_course(cid)
    path = Path(course["local_path"]) / "course.json"
    original = path.read_bytes()
    changed = json.loads(original)
    changed["chapters"][0]["title"] = "CLI 改名"
    atomic_write_json(path, changed)
    assert client.post(f"/api/courses/{cid}/archive").status_code == 400
    assert read_json(path) == changed
    atomic_write_json(path, dict(json.loads(original), chapters=[]))
    assert client.post(f"/api/courses/{cid}/archive").status_code == 400
    assert read_json(path)["chapters"] == []
    path.write_bytes(original)
    stream = svc.generate_chapter_stream(ch, settings, llm_override=FakeLLM())
    async for name, _ in stream:
        if name == "block_saved":
            break
    # Simulate startup recovery before the generator runs its normal cleanup.
    chapter_path = state.course_fs.find_chapter_file(course["slug"], ch)
    assert read_json(chapter_path)["status"] == "generating"
    if crash:
        svc.recover_interrupted_generations()
    await stream.aclose()
    assert read_json(chapter_path)["status"] == "planned"
    blocks = roundtrip()
    assert blocks[0]["content"] and not blocks[1]["content"]
    async for _ in svc.generate_chapter_stream(ch, settings, llm_override=FakeLLM(), resume=True):
        pass
    done = svc.get_chapter_detail(ch)["blocks"]
    assert done[0]["content"] == blocks[0]["content"] and all(b["content"] for b in done)
    assert client.post(f"/api/chapters/{ch}/generate", json={"resume": True}).status_code == 409
    svc.clear_chapter_content(ch)
    assert roundtrip() == []


async def test_chapter_claim_watcher_and_failed_replacement(tmp_path: Path) -> None:
    app = create_app(tmp_path, enable_watcher=False)
    state = app.state
    course = state.course_service.create_course("测试")
    settings = AppSettings()
    async for _ in state.course_service.generate_outline_stream(
        course["id"], settings, llm_override=FakeLLM()
    ):
        pass
    ch = state.course_service.get_course(course["id"])["chapters"][0]["id"]
    svc = state.chapter_service
    fs = state.course_fs
    client = TestClient(app)
    async for name, _ in svc.generate_chapter_stream(ch, settings, llm_override=FakeLLM()):
        if name == "block_saved":
            path = fs.find_chapter_file(course["slug"], ch)
            assert sync_chapter_file_to_db(state.db, path, fs) is None
            assert svc.get_chapter_detail(ch)["status"] == "generating"

    old = svc.get_chapter_detail(ch)
    disk = path.read_bytes()
    old_html = fs.list_html_files(course["slug"])[0]
    active = svc.generate_chapter_stream(ch, settings, llm_override=FakeLLM())
    await anext(active)
    assert client.post(f"/api/chapters/{ch}/generate", json={}).status_code == 409
    await active.aclose()
    assert svc.get_chapter_detail(ch) == old

    class Interrupted(FakeLLM):
        async def stream(self, messages, temperature=0.4):
            if "源代码" in messages[0].content:
                raise TimeoutError
            yield "暂存内容"

    with pytest.raises(TimeoutError):
        async for name, _ in svc.generate_chapter_stream(ch, settings, llm_override=Interrupted()):
            if name == "block_staged":
                assert svc.get_chapter_detail(ch)["blocks"] == old["blocks"]
    assert svc.get_chapter_detail(ch) == old
    assert path.read_bytes() == disk
    assert old_html in fs.list_html_files(course["slug"])
    for blocks in ([], "bad", [old["blocks"][0], {}], [old["blocks"][0]] * 2):
        atomic_write_json(path, dict(old, title="拒绝导入", blocks=blocks))
        assert sync_chapter_file_to_db(state.db, path, fs) is None
    wrong = tmp_path / "courses" / "other" / "chapters" / "01.json"
    atomic_write_json(wrong, dict(old, title="另一门课"))
    assert sync_chapter_file_to_db(state.db, wrong, fs) is None
    assert svc.get_chapter_detail(ch) == old
    path.write_bytes(disk)
    async for _ in svc.generate_chapter_stream(ch, settings, llm_override=FakeLLM()):
        pass
    assert old_html not in fs.list_html_files(course["slug"])
    new = svc.get_chapter_detail(ch)
    assert new["status"] == "ready" and [b["ord"] for b in new["blocks"]] == [0, 1, 2]
    assert read_json(path)["blocks"][0]["id"] != old["blocks"][0]["id"]
    # Simulate restart after interruption with either a committed or partial disk snapshot.
    for disk_status, expected in (("ready", "ready"), ("generating", "planned")):
        atomic_write_json(path, dict(new, status=disk_status))
        with state.db.session() as conn:
            conn.execute("UPDATE chapters SET status='generating' WHERE id=?", (ch,))
        svc.recover_interrupted_generations()
        assert svc.get_chapter_detail(ch)["status"] == expected
        assert svc.get_chapter_detail(ch)["blocks"] == new["blocks"]


def test_outline_confirmation_cleanup_and_sandbox(tmp_path: Path, monkeypatch) -> None:
    app = create_app(tmp_path, enable_watcher=False)
    state = app.state
    client = TestClient(app)
    for service in ("course_service", "chapter_service"):
        monkeypatch.setattr(
            f"organon.services.{service}.resolve_llm_provider", lambda *a, **kw: FakeLLM()
        )
    cid = state.course_service.create_course("线代")["id"]
    url = f"/api/courses/{cid}/outline/generate"
    for _ in range(2):
        assert "event: done" in client.post(url, json={}).text
    course = state.course_service.get_course(cid)
    ch = course["chapters"][0]["id"]
    assert "event: done" in client.post(f"/api/chapters/{ch}/generate", json={}).text
    html = state.course_fs.list_html_files(course["slug"])[0]
    resp = client.get(f"/api/courses/{cid}/html/{html}")
    assert resp.status_code == 200
    csp = resp.headers["Content-Security-Policy"]
    assert "sandbox allow-scripts" in csp and "allow-same-origin" not in csp
    assert client.post(url, headers={"Origin": "null"}, json={}).status_code == 403
    assert client.post(url, json={}).status_code == 409
    state.idea_service.create_idea(cid, "chapter", "a", "b", chapter_id=ch)
    state.idea_service.create_idea(cid, "chat", "c", "d")
    with state.db.session() as conn:
        conn.execute(
            "INSERT INTO question_units(id,course_id,chapter_id,updated_at) VALUES('q1',?,?,?)",
            (cid, ch, "2026-12-30"),
        )
    qfile = state.question_service._sync_question_disk("q1") / "question.json"
    assert client.post(f"/api/courses/{cid}/outline/confirm").is_success
    assert "event: done" in client.post(url, json={"existing_content": "preserve"}).text
    assert state.course_service.get_course(cid)["outline_status"] == "confirmed"
    assert client.patch(f"/api/chapters/{ch}", json={"title": "新标题"}).is_success
    assert client.post(f"/api/chapters/{ch}/refresh").json()["chapter"]["title"] == "新标题"
    assert state.chapter_service.get_chapter_detail(ch)["blocks"]
    assert qfile.exists() and len(state.idea_service.list_ideas(cid)) == 2
    assert "event: done" in client.post(url, json={"existing_content": "reset"}).text
    assert not qfile.exists()
    assert state.question_service.refresh_from_disk()["questions"] == []
    assert state.chapter_service.get_chapter_detail(ch) is None
    assert not state.course_fs.list_html_files(course["slug"])
    assert [i["source_type"] for i in state.idea_service.list_ideas(cid)] == ["chat"]
