"""Regression tests for v1.1.1 full-stack audit Batch 1 fixes.

Covers:
- KB refresh & sync: P0-03, P1-08, P1-09, P1-10, P1-11
- Course archive & restore: P0-01, P0-02, P0-05, P1-06, P1-07, P2-25
- Practice grading & choice consistency: P0-04, P1-14, P1-15, P1-16
"""

from __future__ import annotations

import asyncio
import json
import shutil
import zipfile
from collections.abc import AsyncIterator, Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient

from organon.main import create_app
from organon.models.settings import AppSettings
from organon.providers.llm import BaseLLMProvider, LLMMessage
from organon.routers.kb import _fetch_webpage
from organon.services.archive_service import archive_course_to_zip, list_archived_courses


class _CallbackLLM(BaseLLMProvider):
    """Stub LLM that can invoke a side-effect callback mid-request (to simulate concurrency)."""

    def __init__(self, reply: str, on_call: Callable[[], None] | None = None) -> None:
        self.reply = reply
        self.on_call = on_call

    async def complete(self, messages: list[LLMMessage], temperature: float = 0.3) -> str:
        if self.on_call is not None:
            self.on_call()
        return self.reply

    async def stream(
        self, messages: list[LLMMessage], temperature: float = 0.4
    ) -> AsyncIterator[str]:
        yield self.reply


def _seed_question(app, course_id: str, qid: str, qtype: str, stem: str, answer: str) -> None:
    with app.state.db.session() as conn:
        conn.execute(
            """
            INSERT INTO question_units(
                id, course_id, chapter_id, chapter_number, round_number,
                question_type, title, difficulty, status, flagged,
                answer_revealed, knowledge_points_json, extra_meta_json,
                blocks_json, review_json, updated_at
            ) VALUES (?, ?, NULL, 1, 1, ?, '审计测试题', 'medium', 'todo', 0, 0,
                      '[]', '{}', ?, '{}', '2026-01-01')
            """,
            (
                qid,
                course_id,
                qtype,
                json.dumps(
                    [
                        {"type": "stem", "content": stem},
                        {"type": "answer", "content": answer},
                        {"type": "idea", "content": ""},
                    ],
                    ensure_ascii=False,
                ),
            ),
        )


@pytest.mark.asyncio
async def test_kb_audit_p0_03_and_p1_08_to_11(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)
    kb = app.state.kb
    kb_dir: Path = kb.kb_dir

    # --- P0-03: Ordinary user folder containing original.md must NEVER be deleted on refresh ---
    user_folder = kb_dir / "my_textbooks"
    user_folder.mkdir(parents=True, exist_ok=True)
    orig_md = user_folder / "original.md"
    orig_md.write_text("# 用户讲义\n\n正交投影与最小二乘法。", encoding="utf-8")
    companion = user_folder / "keep_me.txt"
    companion.write_text("important user file", encoding="utf-8")

    res1 = kb.refresh_from_disk()
    assert res1["imported_count"] == 2

    # Rename original.md -> renamed.md and refresh (both destructive & non-destructive)
    renamed_md = user_folder / "renamed.md"
    orig_md.rename(renamed_md)
    kb.sync_for_generation()
    kb.refresh_from_disk()

    assert user_folder.is_dir(), "P0-03 regression: user folder was deleted!"
    assert companion.is_file() and companion.read_text(encoding="utf-8") == "important user file"
    assert renamed_md.is_file()

    # --- P1-09: In-place modification of tracked file re-indexes doc_chunks on refresh ---
    book_md = kb_dir / "book.md"
    book_md.write_text("# 章节一\n\nOLD_TOKEN_ALPHA 内容段落。", encoding="utf-8")
    kb.refresh_from_disk()

    with app.state.db.session() as conn:
        old_hits = conn.execute(
            "SELECT content FROM doc_chunks WHERE content LIKE '%OLD_TOKEN_ALPHA%'"
        ).fetchall()
    assert len(old_hits) >= 1

    book_md.write_text(
        "# 章节一\n\nNEW_TOKEN_BETA 已经更新的全新正文内容段落。",
        encoding="utf-8",
    )
    kb.refresh_from_disk()

    with app.state.db.session() as conn:
        still_old = conn.execute(
            "SELECT content FROM doc_chunks WHERE content LIKE '%OLD_TOKEN_ALPHA%'"
        ).fetchall()
        now_new = conn.execute(
            "SELECT content FROM doc_chunks WHERE content LIKE '%NEW_TOKEN_BETA%'"
        ).fetchall()
    assert len(still_old) == 0, "P1-09 regression: stale chunks survived in-place edit"
    assert len(now_new) >= 1

    for version in ("third", "fourth"):
        book_md.write_text(version, encoding="utf-8")
        assert kb.refresh_from_disk()["updated_count"] == 1
        doc = next(d for d in kb.list_documents() if d["title"] == "book")
        assert version in kb.get_document_content(doc["id"])["markdown"]

    # --- P1-10: Bare PDF dropped into kb_dir has readable markdown in get_document_content ---
    bare_pdf = kb_dir / "bare_linear_algebra.pdf"
    pdf_doc = pymupdf.open()
    page = pdf_doc.new_page()
    page.insert_text((72, 72), "Linear Algebra Bare PDF Test Content 2026")
    pdf_doc.save(bare_pdf)
    pdf_doc.close()

    kb.refresh_from_disk()
    docs = kb.list_documents()
    pdf_entry = next((d for d in docs if "bare_linear_algebra" in d["title"]), None)
    assert pdf_entry is not None
    content = kb.get_document_content(pdf_entry["id"])
    assert content is not None
    assert "Linear Algebra Bare PDF Test Content 2026" in content["markdown"]

    # --- P1-11: Blank file is NOT imported as 0-chunk ready and leaves no orphan cache dir ---
    before_kb_dirs = {p.name for p in kb_dir.iterdir() if p.is_dir() and p.name.startswith("kb_")}
    blank_md = kb_dir / "blank_empty.md"
    blank_md.write_text("   \n\n\t  ", encoding="utf-8")
    kb.refresh_from_disk()
    docs_after = kb.list_documents()
    assert not any("blank_empty" in d["title"] for d in docs_after)
    after_kb_dirs = {p.name for p in kb_dir.iterdir() if p.is_dir() and p.name.startswith("kb_")}
    assert after_kb_dirs == before_kb_dirs, "P1-11 regression: orphan kb_* cache dir leaked"

    # --- P1-08: sync_for_generation() does NOT prune existing DB records when kb_dir switches ---
    doc_count_before = len(kb.list_documents())
    assert doc_count_before >= 2
    empty_kb = tmp_path / "empty_kb"
    empty_kb.mkdir(parents=True, exist_ok=True)
    kb.kb_dir = empty_kb
    sync_res = kb.sync_for_generation()
    assert sync_res["removed_count"] == 0
    assert len(kb.list_documents()) == doc_count_before


def test_archive_audit_p0_01_02_05_and_p1_06_07(tmp_path: Path) -> None:
    # --- P1-06 + P0-01 + P0-02: Custom courses_dir restore hydrates chapters & blocks ---
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)
    custom_courses = tmp_path / "custom_courses_root"
    custom_courses.mkdir(parents=True, exist_ok=True)
    archives_dir = tmp_path / "data" / "archives"

    with TestClient(app) as client:
        # Configure custom courses_dir
        patch_res = client.patch(
            "/api/settings",
            json={"general": {"courses_dir": str(custom_courses)}},
        )
        assert patch_res.status_code == 200, patch_res.text

        # P0-05: Setting archives_dir inside courses_dir must be rejected (400)
        bad_arch_cfg = client.patch(
            "/api/settings",
            json={
                "general": {
                    "courses_dir": str(custom_courses),
                    "archives_dir": str(custom_courses / "nested_archives"),
                }
            },
        )
        assert bad_arch_cfg.status_code == 400

        # Create course with a generated chapter + a question
        course = client.post(
            "/api/courses", json={"title": "微积分归档测试", "brief": "初始简介"}
        ).json()
        cid = course["id"]
        slug = course["slug"]

        # Create chapter on disk & DB
        ch_id = "ch_limit_1"
        with app.state.db.session() as conn:
            conn.execute(
                """
                INSERT INTO chapters(
                    id, course_id, chapter_number, title, summary_md, status, updated_at
                ) VALUES (?, ?, 1, '第一章 极限', '极限定义', 'ready', '2026-01-01')
                """,
                (ch_id, cid),
            )
            conn.execute(
                """
                INSERT INTO chapter_blocks(
                    id, chapter_id, ord, block_type, content, meta_json, updated_at
                ) VALUES (
                    'blk_1', ?, 0, 'markdown', '这里是完整的极限推导正文内容。',
                    '{"title":"核心推导"}', '2026-01-01'
                )
                """,
                (ch_id,),
            )
        app.state.course_fs.write_chapter(
            slug,
            {
                "id": ch_id,
                "course_id": cid,
                "chapter_number": 1,
                "title": "第一章 极限",
                "summary_md": "极限定义",
                "status": "ready",
                "blocks": [
                    {
                        "id": "blk_1",
                        "ord": 0,
                        "block_type": "markdown",
                        "content": "这里是完整的极限推导正文内容。",
                        "meta": {"title": "核心推导"},
                    }
                ],
            },
        )

        app.state.course_service.sync_course_disk(cid)
        # Add a DB-only question (disk file not yet written) -> P0-01 syncs before archive
        _seed_question(app, cid, "q_arch_1", "calculation", "求极限", "答案：1")

        # P0-05: Direct service call with archives_dir inside course dir must raise ValueError
        c_dir = app.state.course_fs.course_dir(slug)
        with pytest.raises(ValueError, match="不能位于"):
            archive_course_to_zip(
                cid,
                archives_dir=c_dir / "inside_zip",
                course_service=app.state.course_service,
                question_service=app.state.question_service,
                idea_service=app.state.idea_service,
                course_fs=app.state.course_fs,
            )

        # DB remains authoritative if a chapter snapshot went missing.
        app.state.course_fs.find_chapter_file(slug, ch_id).unlink()
        # Normal archive succeeds and preserves both chapter & question
        arch = client.post(f"/api/courses/{cid}/archive")
        assert arch.status_code == 200, arch.text
        zip_name = arch.json()["filename"]
        zip_file = archives_dir / zip_name
        assert zip_file.is_file()

        # Keep a backup copy of the ZIP for P0-02 conflict test
        dup_zip = archives_dir / f"copy_{zip_name}"
        shutil.copy2(zip_file, dup_zip)

        # Restore into custom courses_dir -> P1-06: chapter blocks must be hydrated into DB
        restored = client.post(f"/api/courses/archives/{zip_name}/restore")
        assert restored.status_code == 200, restored.text
        assert restored.json()["restored"] is True
        restored_qs = client.get("/api/questions", params={"course_id": cid}).json()
        assert len(restored_qs) == 1
        assert restored_qs[0]["id"] == "q_arch_1"
        ch_detail = client.get(f"/api/chapters/{ch_id}")
        assert ch_detail.status_code == 200
        blocks = ch_detail.json()["blocks"]
        assert len(blocks) == 1
        assert "完整的极限推导正文内容" in blocks[0]["content"]

        # P0-02: Modify restored course, then try restoring duplicate ZIP -> 409 Conflict
        with app.state.db.session() as conn:
            conn.execute("UPDATE courses SET title = '已手动修改标题' WHERE id = ?", (cid,))
        conflict = client.post(f"/api/courses/archives/{dup_zip.name}/restore")
        assert conflict.status_code == 409
        assert dup_zip.is_file(), "P0-02 regression: ZIP deleted despite conflict!"
        cur_course = client.get(f"/api/courses/{cid}").json()
        assert cur_course["title"] == "已手动修改标题"

        # P2-25: Corrupted manifest field in one ZIP does not break list_archived_courses
        bad_zip = archives_dir / "bad_manifest.zip"
        with zipfile.ZipFile(bad_zip, "w") as zf:
            zf.writestr(
                "archive_manifest.json",
                json.dumps({"title": "坏清单", "chapter_count": "NaN", "question_count": "oops"}),
            )
        listed = list_archived_courses(archives_dir)
        assert any(item["filename"] == "bad_manifest.zip" for item in listed)

    # --- P1-07: Legacy flat question file q_<id>.json only packs that question, not whole dir ---
    app2 = create_app(data_dir=tmp_path / "data2", enable_watcher=False)
    c1 = app2.state.course_service.create_course("课程一")
    c2 = app2.state.course_service.create_course("课程二")
    _seed_question(app2, c1["id"], "flat_q1", "calculation", "题1", "答1")
    _seed_question(app2, c2["id"], "other_q2", "calculation", "题2", "答2")
    # Write legacy flat file for flat_q1 and remove folder form if any
    q_root = app2.state.question_service.questions_dir
    q_root.mkdir(parents=True, exist_ok=True)
    (q_root / "q_flat_q1.json").write_text(
        json.dumps({"id": "flat_q1", "course_id": c1["id"], "title": "题1"}, ensure_ascii=False),
        encoding="utf-8",
    )
    app2.state.question_service._sync_question_disk("other_q2")

    # Monkeypatch _sync_question_disk to keep flat_q1 in legacy flat form for this test
    orig_sync = app2.state.question_service._sync_question_disk
    app2.state.question_service._sync_question_disk = (
        lambda qid: None if qid == "flat_q1" else orig_sync(qid)
    )
    arch2 = archive_course_to_zip(
        c1["id"],
        archives_dir=tmp_path / "data2" / "archives",
        course_service=app2.state.course_service,
        question_service=app2.state.question_service,
        idea_service=app2.state.idea_service,
        course_fs=app2.state.course_fs,
    )
    with zipfile.ZipFile(arch2["path"], "r") as zf:
        names = set(zf.namelist())
    assert "questions/q_flat_q1/question.json" in names
    assert not any("other_q2" in n for n in names), "P1-07 regression: unrelated question packed!"

    # --- P0-01: Missing course.json aborts archive and retains active data ---
    c2_dir = app2.state.course_fs.course_dir(c2["slug"])
    (c2_dir / "course.json").unlink(missing_ok=True)
    with pytest.raises(ValueError, match="course.json"):
        archive_course_to_zip(
            c2["id"],
            archives_dir=tmp_path / "data2" / "archives",
            course_service=app2.state.course_service,
            question_service=app2.state.question_service,
            idea_service=app2.state.idea_service,
            course_fs=app2.state.course_fs,
        )
    assert app2.state.course_service.get_course(c2["id"]) is not None
    assert app2.state.question_service.get_question("other_q2") is not None


@pytest.mark.asyncio
async def test_practice_audit_p0_04_and_p1_14_15_16(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "data", enable_watcher=False)
    svc = app.state.question_service
    settings = AppSettings()
    course = app.state.course_service.create_course("练习审计课程")
    cid = course["id"]

    # --- P0-04 (AI grading): Concurrent answer edit during evaluation is preserved ---
    _seed_question(app, cid, "q_race_eval", "calculation", "求 3*4", "答案：12")
    svc.save_practice_state("q_race_eval", user_answer="OLD_ANSWER")

    def _concurrent_save() -> None:
        svc.save_practice_state("q_race_eval", user_answer="NEW_ANSWER")

    eval_res = await svc.evaluate_practice_answer(
        "q_race_eval",
        settings,
        user_answer="OLD_ANSWER",
        llm_override=_CallbackLLM(
            '{"score": 60, "is_correct": false, "summary": "旧答案评价"}',
            on_call=_concurrent_save,
        ),
    )
    assert eval_res is not None
    prac = eval_res["extra_meta"]["practice"]
    assert prac["user_answer"] == "NEW_ANSWER", "P0-04 regression: new answer overwritten!"
    assert prac["ai_feedback"]["stale"] is True

    # --- P0-04 (Feynman): Concurrent user_answer edit during Feynman turn is preserved ---
    _seed_question(app, cid, "q_race_feyn", "feynman", "解释特征值", "几何直觉")
    svc.save_practice_state("q_race_feyn", user_answer="BEFORE_FEYN")

    def _concurrent_feyn_note() -> None:
        svc.save_practice_state("q_race_feyn", user_answer="AFTER_FEYN")

    feyn_res = await svc.submit_feynman_turn(
        "q_race_feyn",
        settings,
        explanation="伸缩不旋转",
        llm_override=_CallbackLLM(
            (
                '{"ai_score": 88, "ai_feedback": "不错", '
                '"ai_followup": "复特征值呢？", "completed": false}'
            ),
            on_call=_concurrent_feyn_note,
        ),
    )
    assert feyn_res is not None
    feyn_prac = feyn_res["extra_meta"]["practice"]
    assert feyn_prac["user_answer"] == "AFTER_FEYN"
    assert len(feyn_prac["feynman_turns"]) == 1

    # --- P1-16: Non-JSON LLM response raises ValueError and does NOT record fake 0 score ---
    _seed_question(app, cid, "q_bad_json", "calculation", "求 1+1", "答案：2")
    with pytest.raises(ValueError):
        await svc.evaluate_practice_answer(
            "q_bad_json",
            settings,
            user_answer="2",
            llm_override=_CallbackLLM("这是一段非 JSON 的自然语言评价，没有打分结构。"),
        )
    after_bad = svc.get_question("q_bad_json")
    assert after_bad is not None
    assert "ai_feedback" not in (after_bad["extra_meta"].get("practice") or {})

    # --- P1-14: Updating choice question stem/answer rebuilds choice_data ---
    _seed_question(
        app,
        cid,
        "q_choice_edit",
        "choice",
        "哪项正确？\nA. 甲\nB. 乙\nC. 丙\nD. 丁",
        "正确答案：B",
    )
    svc._save_extra_meta("q_choice_edit", lambda q: q["extra_meta"].update(hint_md="旧提示"))
    # Trigger initial choice_data caching
    init_save = svc.save_practice_state("q_choice_edit", choice_selected=["B"], choice_checked=True)
    assert init_save is not None
    assert init_save["extra_meta"]["practice"]["choice_correct"] is True

    # Edit answer to C via update_question
    updated = svc.update_question(
        "q_choice_edit",
        stem_md="哪项正确？\nA. 甲\nB. 乙\nC. 丙（已修订）\nD. 丁",
        answer_md="正确答案：C",
        idea_md="保留我的笔记",
    )
    assert updated is not None
    assert "hint_md" not in updated["extra_meta"]
    assert updated["extra_meta"]["choice_data"]["correct_options"] == ["C"]
    rechecked = svc.save_practice_state("q_choice_edit", choice_selected=["C"], choice_checked=True)
    assert rechecked is not None
    assert rechecked["extra_meta"]["practice"]["choice_correct"] is True

    # --- P1-15: Out-of-bounds choice_sub_index returns HTTP 400 ---
    multi_stem = (
        "(1) 第一小问：\nA. 1\nB. 2\nC. 3\nD. 4\n\n"
        "(2) 第二小问：\nA. 5\nB. 6\nC. 7\nD. 8"
    )
    multi_ans = "(1) 正确答案：A\n\n(2) 正确答案：D"
    _seed_question(app, cid, "q_multi_oob", "choice", multi_stem, multi_ans)

    with TestClient(app) as client:
        oob_high = client.post(
            "/api/questions/q_multi_oob/practice/save",
            json={"choice_selected": ["A"], "choice_checked": True, "choice_sub_index": 5},
        )
        assert oob_high.status_code == 400
        oob_neg = client.post(
            "/api/questions/q_multi_oob/practice/save",
            json={"choice_selected": ["A"], "choice_checked": True, "choice_sub_index": -1},
        )
        assert oob_neg.status_code in (400, 422)
        q_after = svc.get_question("q_multi_oob")
        assert q_after is not None
        sub_ans = (q_after["extra_meta"].get("practice") or {}).get("choice_sub_answers") or {}
        assert "5" not in sub_ans and "-1" not in sub_ans


@pytest.mark.asyncio
async def test_audit_p1_17_truncation_notice_and_p1_20_restart_hint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_app(data_dir=tmp_path / "active_data", enable_watcher=False)
    svc = app.state.question_service
    settings = AppSettings()
    course = app.state.course_service.create_course("长推导与目录提示测试")
    cid = course["id"]

    # --- P1-17: Oversized user proof/answer sets truncated=True and truncation_notice ---
    _seed_question(app, cid, "q_long_proof", "proof", "证明大定理", "参考证明")
    huge_answer = "证明步骤：" + ("由数学归纳法与柯西施瓦茨不等式可知 " * 1500)
    res = await svc.evaluate_practice_answer(
        "q_long_proof",
        settings,
        user_answer=huge_answer,
        llm_override=_CallbackLLM(
            '{"strengths": ["思路完整"], "weaknesses": ["后半段未见"], "summary": "评语"}'
        ),
    )
    assert res is not None
    fb = res["extra_meta"]["practice"]["ai_feedback"]
    assert fb["truncated"] is True
    assert "用户作答/推导" in fb["truncation_notice"]

    # --- P1-20: Legacy ~/projects/data detection + requires_restart when switching data_root ---
    fake_home = tmp_path / "fake_home"
    legacy_dir = fake_home / "projects" / "data"
    legacy_dir.mkdir(parents=True, exist_ok=True)
    (legacy_dir / "organon.db").write_bytes(b"SQLite format 3\x00")
    monkeypatch.setattr(Path, "home", lambda: fake_home)

    with TestClient(app) as client:
        r_get = client.get("/api/settings")
        assert r_get.status_code == 200
        assert r_get.json()["legacy_data_dir"] == str(legacy_dir.resolve())
        assert r_get.json()["requires_restart"] is False

        other_root = tmp_path / "switched_root"
        r_patch = client.patch(
            "/api/settings",
            json={"general": {"data_root": str(other_root)}},
        )
        assert r_patch.status_code == 200, r_patch.text
        assert r_patch.json()["requires_restart"] is True

    restarted = create_app(tmp_path / "active_data", enable_watcher=False)
    assert restarted.state.db.db_path == other_root.resolve() / "organon.db"
    assert restarted.state.config.data_dir == other_root.resolve()
    restarted.state.course_service.create_course("独立数据库")
    with TestClient(restarted) as client:
        res = client.patch("/api/settings", json={
            "general": {"data_root": str(tmp_path / "active_data")}
        })
        assert res.json()["requires_restart"]
    original = create_app(tmp_path / "active_data", enable_watcher=False)
    assert original.state.db.db_path == (tmp_path / "active_data/organon.db").resolve()
    assert all(c["title"] != "独立数据库" for c in original.state.course_service.list_courses())


def test_kb_delete_preserves_companion_files(tmp_path: Path) -> None:
    kb = create_app(tmp_path, enable_watcher=False).state.kb
    folder = kb.kb_dir / "doc_mynotes"
    folder.mkdir()
    original = folder / "original.md"
    original.write_text("lesson")
    companion = folder / "keep.txt"
    companion.write_text("mine")
    (folder / "parsed.md").write_text("personal")
    (folder / "toc.json").write_text("[]")
    doc = kb.refresh_from_disk()["documents"][0]
    assert "lesson" in kb.get_document_content(doc["id"])["markdown"]
    assert kb.delete_document(doc["id"])
    assert not original.exists()
    assert companion.read_text() == "mine"
    assert (folder / "parsed.md").read_text() == "personal"
    assert (folder / "toc.json").read_text() == "[]"
    assert not (folder / "meta.json").exists()



async def test_webpage_rechecks_redirect_and_limits_body(monkeypatch) -> None:
    async def resolve(host, port, **kwargs):
        addr = "127.0.0.1" if host == "internal.test" else "1.1.1.1"
        return [(0, 0, 0, "", (addr, port))]

    async def response(request):
        assert request.url.host == "1.1.1.1"
        assert request.headers["host"] == "public.test"
        assert request.extensions["sni_hostname"] == "public.test"
        if request.url.path == "/redirect":
            return httpx.Response(302, headers={"location": "https://internal.test/"})
        body = b"x" * (8 * 1024 * 1024 + 1) if request.url.path == "/large" else b"hello"
        return httpx.Response(
            200, headers={"content-type": "text/html"}, stream=httpx.ByteStream(body)
        )

    client = httpx.AsyncClient
    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", resolve)
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(response), **kw)
    )
    assert await _fetch_webpage("https://public.test/") == "hello"
    with pytest.raises(ValueError, match="安全限制"):
        await _fetch_webpage("https://public.test/redirect")
    with pytest.raises(ValueError, match="8 MB"):
        await _fetch_webpage("https://public.test/large")


def test_archive_rejects_incomplete_chapter_and_preserves_zip(tmp_path: Path) -> None:
    app = create_app(tmp_path, enable_watcher=False)
    target = app.state.config.archives_dir / "partial.zip"
    course = {"id": "c1", "slug": "lesson", "chapters": [{"id": "ch1"}]}
    manifest = {"course_id": "c1", "slug": "lesson", "block_ids": {"ch1": ["b1"]}}
    with zipfile.ZipFile(target, "w") as zf:
        zf.writestr("archive_manifest.json", json.dumps(manifest))
        zf.writestr("course/course.json", json.dumps(course))
    with TestClient(app) as client:
        assert client.post("/api/courses/archives/partial.zip/restore").status_code == 400
    assert target.is_file()
    assert app.state.course_service.get_course("c1") is None


def test_practice_upload_and_save_merge(tmp_path, monkeypatch):
    from PIL import Image
    from test_step15_v1_1_1_practice_and_models import _png

    app = create_app(tmp_path, enable_watcher=False)
    svc = app.state.question_service
    cid = app.state.course_service.create_course("并发")["id"]
    _seed_question(app, cid, "proof", "proof", "证明", "略")
    png = _png()
    opened, release = Event(), Event()
    decode = Image.open

    def paused(*args, **kwargs):
        opened.set()
        assert release.wait(5)
        return decode(*args, **kwargs)

    monkeypatch.setattr(Image, "open", paused)
    with ThreadPoolExecutor(max_workers=6) as pool:
        jobs = [pool.submit(svc.upload_proof_image, "proof", "a.png", png) for _ in range(6)]
        assert opened.wait(5)
        svc.save_practice_state("proof", user_answer="NEW")
        release.set()
        for job in jobs:
            assert job.result()
    record = svc.get_question("proof")["extra_meta"]["practice"]
    assert record["user_answer"] == "NEW"
    assert len({i["filename"] for i in record["proof_images"]}) == 6
    folder = svc.question_dir("proof")
    assert json.loads((folder / "question.json").read_text())["extra_meta"]["practice"] == record
    next((folder / "proof_images").glob("*.png")).unlink()
    res = TestClient(app).post(f"/api/courses/{cid}/archive")
    assert res.status_code == 400 and svc.get_question("proof")


def test_archive_late_file_keeps_course(tmp_path, monkeypatch):
    app = create_app(tmp_path, enable_watcher=False)
    svc = app.state.course_service
    course = svc.create_course("late")
    path = Path(course["local_path"]) / "late.md"
    delete = svc.delete_course

    def late_write(*args, **kwargs):
        path.write_text("new")
        return delete(*args, **kwargs)

    monkeypatch.setattr(svc, "delete_course", late_write)
    result = TestClient(app).post(f"/api/courses/{course['id']}/archive")
    assert result.status_code == 400
    assert path.read_text() == "new" and svc.get_course(course["id"])
    assert not list(app.state.config.archives_dir.glob("*.zip"))


def test_archive_preserves_replaced_file_during_cleanup(tmp_path, monkeypatch):
    app = create_app(tmp_path, enable_watcher=False)
    course = app.state.course_service.create_course("cleanup")
    path = Path(course["local_path"]) / "notes.md"
    path.write_text("old")
    rename = Path.rename

    def late_edit(self, target):
        if self == path:
            path.write_text("new content")
        return rename(self, target)

    monkeypatch.setattr(Path, "rename", late_edit)
    res = TestClient(app).post(f"/api/courses/{course['id']}/archive")
    assert res.is_success
    assert path.read_text() == "new content"
    with zipfile.ZipFile(res.json()["path"]) as zf:
        assert zf.read("course/notes.md") == b"old"


def test_archive_external_edit_and_restore_scope(tmp_path):
    app = create_app(tmp_path, enable_watcher=False)
    client = TestClient(app)
    svc = app.state.question_service
    a, b = [app.state.course_service.create_course(t)["id"] for t in ("A", "B")]
    _seed_question(app, a, "other", "calculation", "stem", "answer")
    path = svc._sync_question_disk("other") / "question.json"
    data = json.loads(path.read_text())
    data["blocks"][-1]["content"] = "fresh CLI note"
    path.write_text(json.dumps(data))
    assert client.post(f"/api/courses/{a}/archive").status_code == 400
    assert "fresh CLI note" in path.read_text()
    filename = client.post(f"/api/courses/{b}/archive").json()["filename"]
    assert client.post(f"/api/courses/archives/{filename}/restore").status_code == 200
    assert svc.get_question("other")["blocks"][-1]["content"] == ""
    svc.sync_question_file(path)
    assert svc.get_question("other")["blocks"][-1]["content"] == "fresh CLI note"


def test_archive_rejects_stale_ideas(tmp_path):
    app = create_app(tmp_path, enable_watcher=False)
    course = app.state.course_service.create_course("notes")
    cid = course["id"]
    svc = app.state.idea_service
    idea = svc.create_idea(cid, "chat", "quote", "new")
    path = Path(course["local_path"]) / "ideas" / "ideas.json"
    path.write_text("[]")
    client = TestClient(app)
    assert client.post(f"/api/courses/{cid}/archive").status_code == 400
    assert svc.list_ideas(cid) == [idea] and path.read_text() == "[]"
    path.unlink()
    filename = client.post(f"/api/courses/{cid}/archive").json()["filename"]
    assert client.post(f"/api/courses/archives/{filename}/restore").is_success
    assert svc.list_ideas(cid) == [idea]


def test_archive_unsynced_overview_and_missing_ideas(tmp_path):
    app = create_app(tmp_path, enable_watcher=False)
    client = TestClient(app)
    course = app.state.course_service.create_course("external")
    cid = course["id"]
    path = Path(course["local_path"]) / "course.json"
    old = path.read_bytes()
    path.write_text(json.dumps(dict(json.loads(old), overview_md="external edit")))
    assert client.post(f"/api/courses/{cid}/archive").status_code == 400
    assert "external edit" in path.read_text()
    path.write_bytes(old)
    app.state.idea_service.create_idea(cid, "chat", "quote", "draft")
    name = client.post(f"/api/courses/{cid}/archive").json()["filename"]
    folder = app.state.config.archives_dir
    with zipfile.ZipFile(folder / name) as src, zipfile.ZipFile(folder / "bad.zip", "w") as dst:
        for key in src.namelist():
            if not key.endswith("ideas.json"):
                dst.writestr(key, src.read(key))
    assert client.post("/api/courses/archives/bad.zip/restore").status_code == 400
    assert (folder / "bad.zip").exists()
    with zipfile.ZipFile(folder / name) as src, zipfile.ZipFile(folder / "empty.zip", "w") as dst:
        for key in src.namelist():
            data = src.read(key)
            if key.endswith("ideas.json"):
                ideas = json.loads(data)
                del ideas[0]["content_md"]
                data = json.dumps(ideas)
            dst.writestr(key, data)
    assert client.post("/api/courses/archives/empty.zip/restore").status_code == 400
    assert (folder / "empty.zip").exists()
    assert client.post(f"/api/courses/archives/{name}/restore").is_success


def test_workspace_switch_keeps_live_paths_and_destination_settings(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    other = TestClient(create_app(b, enable_watcher=False))
    custom = str(tmp_path / "custom")
    assert other.patch("/api/settings", json={"general": {"kb_dir": custom}}).is_success
    app = create_app(a, enable_watcher=False)
    client = TestClient(app)
    assert client.patch("/api/settings", json={"general": {"data_root": str(b)}}).is_success
    c = app.state.course_service.create_course("pending")
    assert Path(c["local_path"]).parent == a.resolve() / "courses"
    assert client.post("/api/courses/refresh").is_success
    assert app.state.course_service.get_course(c["id"])
    target = create_app(a, enable_watcher=False).state
    assert target.db.db_path == b.resolve() / "organon.db"
    assert target.kb.kb_dir == Path(custom).resolve()


def test_stale_kb_recovery(tmp_path):
    kb = create_app(tmp_path, enable_watcher=False).state.kb
    path = kb.kb_dir / "paper.md"
    path.write_text("first")
    doc = kb.refresh_from_disk()["documents"][0]["id"]
    cat = kb.create_category("test")["id"]
    kb.assign_document_category(doc, cat)
    shutil.rmtree(kb.cache_folder(doc))
    path.write_text("   ")
    kb.refresh_from_disk()
    assert kb.get_document(doc)["status"] == "stale"
    assert "first" not in kb.get_document_content(doc)["markdown"]
    assert not kb.resolve_doc_ids_for_categories([cat])
    path.write_text("recovered")
    kb.refresh_from_disk()
    assert kb.resolve_doc_ids_for_categories([cat]) == [doc]
    assert "recovered" in kb.get_document_content(doc)["markdown"]
    cache = kb.cache_folder(doc)
    assert kb.delete_document(doc)
    assert not cache.exists()


def test_practice_stale_window_cannot_overwrite(tmp_path):
    app = create_app(tmp_path, enable_watcher=False)
    cid = app.state.course_service.create_course("windows")["id"]
    _seed_question(app, cid, "q1", "choice", "A. X\nB. Y", "答案：B")
    _seed_question(app, cid, "q2", "calculation", "1+1", "2")
    _seed_question(app, cid, "q3", "feynman", "解释", "略")
    client = TestClient(app)
    url = "/api/questions/q1/practice/save"
    base = {"expected_selected": [], "choice_checked": True}
    assert client.post(url, json=dict(base, choice_selected=["B"])).is_success
    assert client.post(url, json=dict(base, choice_selected=["A"])).status_code == 409
    svc = app.state.question_service
    assert svc.get_question("q1")["extra_meta"]["practice"]["choice_selected"] == ["B"]

    url = "/api/questions/q2/practice/"
    assert client.post(url + "save", json={"user_answer": "new"}).is_success
    stale = {"expected_answer": "", "user_answer": "old"}
    for action in ("save", "evaluate"):
        assert client.post(url + action, json=stale).status_code == 409
    assert svc.get_question("q2")["extra_meta"]["practice"]["user_answer"] == "new"
    stale["expected_answer"] = "new"
    assert client.post(url + "save", json=stale).is_success

    url = "/api/questions/q3/practice/feynman"
    assert client.post(url, json={"reset": True}).is_success
    for reset in (True, False):
        res = client.post(url, json={"reset": reset, "expected_revision": ""})
        assert res.status_code == 409


async def test_feedback_order_and_validation(tmp_path):
    app = create_app(tmp_path, enable_watcher=False)
    svc = app.state.question_service
    cid = app.state.course_service.create_course("评价")["id"]
    _seed_question(app, cid, "test", "calculation", "1+1", "2")
    _seed_question(app, cid, "options", "choice", "A. X\nB. Y", "答案：B")
    with pytest.raises(ValueError):
        svc.save_practice_state("options", choice_selected=["D"], choice_checked=True)

    async def grade(answer, model):
        return await svc.evaluate_practice_answer(
            "test", AppSettings(), user_answer=answer, llm_override=model
        )

    class Slow:
        async def complete(self, *args, **kwargs):
            await grade("new", _CallbackLLM('{"score":99}'))
            return '{"score":11}'

    with pytest.raises(ValueError, match="更新的评价"):
        await grade("old", Slow())
    for raw in ('{"score":-1}', '{"score":105}', '{"score":0,"is_correct":"false"}'):
        with pytest.raises(ValueError):
            await grade("new", _CallbackLLM(raw))
    state = svc.get_question("test")["extra_meta"]["practice"]
    assert state["user_answer"] == "new" and state["ai_feedback"]["score"] == 99
    saved = svc.save_practice_state("test", user_answer="revised")
    assert "ai_feedback" not in saved["extra_meta"]["practice"]
