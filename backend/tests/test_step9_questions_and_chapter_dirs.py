"""Step 9 tests: chapter-scoped HTML dirs, quiz presets, 4-tier difficulty & round compaction."""

from __future__ import annotations

import json
import os
import sqlite3
from collections import Counter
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
from organon.services.question_service import (
    QuestionService,
    compute_difficulty_plan,
)
from organon.storage.course_fs import CourseFS, read_json

POLLUTED_Q_HTML = """```html
<!doctype html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><title>交互题画布</title></head>
<body><canvas id="q" width="320" height="200"></canvas><script>console.log(1)</script></body>
</html>
```
### 说明文字
这段不该出现在 HTML 里
"""


class FakeQuizAndChapterLLM(BaseLLMProvider):
    def __init__(self) -> None:
        self.call_count = 0

    async def complete(self, messages: list[LLMMessage], temperature: float = 0.3) -> str:
        sys_text = messages[0].content
        user_text = messages[1].content
        self.call_count += 1

        if "教材结构编排器" in sys_text:
            return json.dumps(
                {
                    "blocks": [
                        {
                            "block_type": "markdown",
                            "short_title": "矩阵与线性映射",
                            "summary": "阐述线性映射与矩阵坐标表示。",
                            "goal": "建立映射直觉",
                        },
                        {
                            "block_type": "interactive",
                            "short_title": "三维映射交互图",
                            "summary": "实时拖拽基向量观察像空间。",
                            "goal": "三维交互可视化",
                        },
                    ],
                    "quiz_preset": {
                        "difficulty": "hard",
                        "count": 10,
                        "question_types": ["problem", "interactive", "creative"],
                        "rationale": "本章兼具严格证明与三维几何可视化，建议大题、交互与创新结合。",
                    },
                },
                ensure_ascii=False,
            )

        if "命题组长" in sys_text:
            # Parse requested slot count from prompt
            marker = "本轮槽位配置（严格按顺序和属性）："
            after = user_text.split(marker, 1)[1].splitlines()[0]
            slots = json.loads(after)
            return json.dumps(
                [
                    {
                        "index": s["index"],
                        "title": f"题{self.call_count}-{s['index']}（{s['question_type']}）",
                        "knowledge_points": ["四基本子空间", "秩-零化度定理"],
                        "source_mode": "hybrid",
                        "sub_plan": "(1) 3维实例 → (2) 推导 → (3) 反例",
                    }
                    for s in slots
                ],
                ensure_ascii=False,
            )

        if "命题专家" in sys_text:
            is_interactive = "interactive" in sys_text
            return json.dumps(
                {
                    "title": f"精选习题 #{self.call_count}",
                    "knowledge_points": ["四基本子空间", "正交补"],
                    "source_mode": "hybrid",
                    "source_citations": ["线性代数讲义 p.15"],
                    "sub_question_count": 3,
                    "stem_md": (
                        "设 $A \\in \\mathbb{R}^{3\\times 4}$ 为非退化矩阵：\n"
                        "(1) 计算 $\\operatorname{rank}(A)$；\n"
                        "(2) 证明 $\\operatorname{Null}(A) \\perp \\operatorname{Row}(A)$；\n"
                        "(3) 构造满秩失效的反例。"
                    ),
                    "answer_md": "待审校原解：$\\operatorname{rank}(A) = 2$。",
                    "interactive_html": POLLUTED_Q_HTML if is_interactive else "",
                },
                ensure_ascii=False,
            )

        if "习题审校专家" in sys_text:
            batch = json.loads(user_text)
            out = []
            for idx, item in enumerate(batch):
                if idx == 0:
                    out.append(
                        {
                            "id": item["id"],
                            "ok": False,
                            "note": "修正第(1)问数值验算细节",
                            "fixed_stem_md": "",
                            "fixed_answer_md": (
                                "已审校精确解答：(1) $\\operatorname{rank}(A)=3$；"
                                "(2) 由行向量内积为零得证。"
                            ),
                        }
                    )
                else:
                    out.append(
                        {
                            "id": item["id"],
                            "ok": True,
                            "note": "数值与推导完全自洽",
                            "fixed_stem_md": "",
                            "fixed_answer_md": "",
                        }
                    )
            return json.dumps(out, ensure_ascii=False)

        return "ok"

    async def stream(
        self, messages: list[LLMMessage], temperature: float = 0.4
    ) -> AsyncIterator[str]:
        sys_text = messages[0].content
        if "HTML5" in sys_text:
            yield POLLUTED_Q_HTML
        else:
            yield "## 矩阵与线性映射\n\n$T(v) = Av$。"


def test_four_tier_difficulty_distribution_exact_ratios() -> None:
    assert Counter(compute_difficulty_plan("easy", 10)) == {"easy": 10}
    assert Counter(compute_difficulty_plan("medium", 10)) == {"easy": 4, "medium": 6}
    assert Counter(compute_difficulty_plan("hard", 10)) == {"easy": 2, "medium": 4, "hard": 4}
    assert Counter(compute_difficulty_plan("expert", 10)) == {
        "medium": 3,
        "hard": 4,
        "expert": 3,
    }
    assert compute_difficulty_plan("expert", 1) == ["expert"]


@pytest.mark.asyncio
async def test_chapter_html_isolated_in_chapter_dir_and_quiz_preset(tmp_path: Path) -> None:
    db = Database(tmp_path / "organon.db")
    init_db(db)
    course_fs = CourseFS(tmp_path / "courses")
    kb = KBService(db, tmp_path / "kb")
    course_svc = CourseService(db, course_fs, kb)
    chapter_svc = ChapterService(db, course_fs, kb, course_svc)
    llm = FakeQuizAndChapterLLM()

    course = course_svc.create_course("线性代数", brief="第一性原理")
    with db.session() as conn:
        conn.execute(
            """
            INSERT INTO chapters(
                id, course_id, chapter_number, title, summary_md, status, updated_at
            )
            VALUES ('ch01', ?, 1, '线性映射与子空间', '核心概述', 'planned', '2026-12-30')
            """,
            (course["id"],),
        )

    async for _evt, _data in chapter_svc.generate_chapter_stream(
        "ch01", AppSettings(), llm_override=llm
    ):
        pass

    detail = chapter_svc.get_chapter_detail("ch01")
    assert detail is not None
    # Verify LLM-recommended quiz_preset was saved on chapter
    assert detail["quiz_preset"]["difficulty"] == "hard"
    assert detail["quiz_preset"]["count"] == 10
    assert detail["quiz_preset"]["question_types"] == ["calculation", "interactive", "synthesis"]

    # Verify interactive HTML lives strictly inside chapters/ch01_ch01/html/, NOT course root html/
    inter_blk = next(b for b in detail["blocks"] if b["block_type"] == "interactive")
    fname = str(inter_blk["meta"]["html_filename"])
    ch_html = course_fs.chapter_dir(course["slug"], 1, "ch01") / "html" / fname
    root_html = course_fs.course_dir(course["slug"]) / "html" / fname
    assert ch_html.is_file()
    assert not root_html.exists()
    assert ch_html.read_text(encoding="utf-8").endswith("</html>")


def test_opening_legacy_root_html_auto_migrates_to_chapter_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ORGANON_DISABLE_OS_OPEN", "1")
    app = create_app(data_dir=tmp_path, enable_watcher=False)
    with TestClient(app) as client:
        c = client.post("/api/courses", json={"title": "微积分", "brief": "测试"}).json()
        db = app.state.db
        course_fs: CourseFS = app.state.course_fs
        with db.session() as conn:
            conn.execute(
                """
                INSERT INTO chapters(
                    id, course_id, chapter_number, title, summary_md, status, updated_at
                )
                VALUES ('ch_leg', ?, 2, '导数与微分', '概述', 'ready', '2026-12-30')
                """,
                (c["id"],),
            )
            conn.execute(
                """
                INSERT INTO chapter_blocks(
                    id, chapter_id, ord, block_type, content, meta_json, updated_at
                )
                VALUES ('blk_leg', 'ch_leg', 0, 'interactive', '<html></html>', ?, '2026-12-30')
                """,
                (json.dumps({"short_title": "切线演示", "html_filename": "ch02_blk_leg.html"}),),
            )

        # Simulate legacy file mistakenly sitting in course root html/
        legacy_path = course_fs.write_html(
            c["slug"], "ch02_blk_leg.html", "<!doctype html><html><body>Legacy</body></html>"
        )
        assert legacy_path.is_file()

        # Opening externally via /api/fs/open auto-moves it into chapter folder
        res = client.post(
            "/api/fs/open",
            json={
                "resource_type": "chapter_html",
                "course_id": c["id"],
                "chapter_id": "ch_leg",
                "filename": "ch02_blk_leg.html",
            },
        )
        assert res.status_code == 200
        opened_path = Path(res.json()["path"])
        assert "chapters" in opened_path.parts
        assert opened_path.is_file()
        assert not legacy_path.exists()
        assert not (course_fs.course_dir(c["slug"]) / "html").exists()


@pytest.mark.asyncio
async def test_multi_round_questions_review_and_dynamic_round_compaction(
    tmp_path: Path,
) -> None:
    db = Database(tmp_path / "organon.db")
    init_db(db)
    course_fs = CourseFS(tmp_path / "courses")
    kb = KBService(db, tmp_path / "kb")
    course_svc = CourseService(db, course_fs, kb)
    chapter_svc = ChapterService(db, course_fs, kb, course_svc)
    q_svc = QuestionService(
        db, tmp_path / "questions", course_fs, kb, course_svc, chapter_svc
    )
    llm = FakeQuizAndChapterLLM()

    course = course_svc.create_course("线性代数", brief="核心课程")
    with db.session() as conn:
        conn.execute(
            """
            INSERT INTO chapters(
                id, course_id, chapter_number, title, summary_md, status, updated_at
            )
            VALUES ('ch01', ?, 1, '四基本子空间', '概述', 'ready', '2026-12-30')
            """,
            (course["id"],),
        )
        conn.execute(
            """
            INSERT INTO chapter_blocks(
                id, chapter_id, ord, block_type, content, meta_json, updated_at
            )
            VALUES ('blk01', 'ch01', 0, 'markdown', '四基本子空间核心定理正文', '{}', '2026-12-30')
            """
        )

    # Generate 3 rounds: Round 1 (3 qs incl interactive), Round 2 (2 qs), Round 3 (2 qs)
    for cnt, qtypes in [
        (3, ["choice", "interactive", "creative"]),
        (2, ["problem", "short_answer"]),
        (2, ["essay", "problem"]),
    ]:
        async for _evt, _data in q_svc.generate_chapter_questions_stream(
            "ch01",
            AppSettings(),
            difficulty_tier="hard",
            count=cnt,
            question_types=qtypes,
            llm_override=llm,
        ):
            pass

    rounds_initial = q_svc.get_chapter_rounds_summary("ch01")
    assert [(r["round_number"], r["count"]) for r in rounds_initial] == [
        (1, 3),
        (2, 2),
        (3, 2),
    ]

    # Verify Round 1 interactive question HTML is sanitized + review fixed first question
    r1_qs = q_svc.list_questions(chapter_id="ch01", round_number=1)
    assert any(q["review"].get("auto_fixed") for q in r1_qs)
    inter_q = next(q for q in r1_qs if q["question_type"] == "interactive")
    q_html = q_svc.get_question_html(inter_q["id"])
    assert q_html is not None
    assert q_html.endswith("</html>")
    assert "### 说明文字" not in q_html

    # Case A: Delete Round 2 questions ONE BY ONE until Round 2 is empty -> Round 3 becomes Round 2!
    r2_qs = q_svc.list_questions(chapter_id="ch01", round_number=2)
    assert len(r2_qs) == 2

    q_svc.delete_question(r2_qs[0]["id"])
    # Still 1 question left in Round 2 -> rounds stay [1, 2, 3]
    assert [r["round_number"] for r in q_svc.get_chapter_rounds_summary("ch01")] == [1, 2, 3]

    q_svc.delete_question(r2_qs[1]["id"])
    # Round 2 now completely empty -> former Round 3 MUST immediately compact to Round 2!
    rounds_after_single_deletes = q_svc.get_chapter_rounds_summary("ch01")
    assert [(r["round_number"], r["count"]) for r in rounds_after_single_deletes] == [
        (1, 3),
        (2, 2),
    ]
    # Also verify disk question.json reflects updated round_number == 2
    r2_now = q_svc.list_questions(chapter_id="ch01", round_number=2)
    for q in r2_now:
        disk_q = read_json(q_svc.question_dir(q["id"]) / "question.json")
        assert disk_q["round_number"] == 2

    # Case B: Generate a new Round 3, then delete ENTIRE Round 2 -> Round 3 compacts to Round 2!
    async for _evt, _data in q_svc.generate_chapter_questions_stream(
        "ch01",
        AppSettings(),
        difficulty_tier="expert",
        count=2,
        question_types=["problem"],
        llm_override=llm,
    ):
        pass
    assert [(r["round_number"], r["count"]) for r in q_svc.get_chapter_rounds_summary("ch01")] == [
        (1, 3),
        (2, 2),
        (3, 2),
    ]

    del_res = q_svc.delete_round("ch01", 2)
    assert del_res["deleted_count"] == 2
    assert [(r["round_number"], r["count"]) for r in del_res["rounds"]] == [(1, 3), (2, 2)]

    # Case C: Update question status, flag, reveal answer, and personal idea Markdown
    first_id = r1_qs[0]["id"]
    updated = q_svc.update_question(
        first_id,
        status="mastered",
        flagged=True,
        answer_revealed=True,
        idea_md="用秩-零化度定理秒解：$r + n - r = n$。",
    )
    assert updated is not None
    assert updated["status"] == "mastered"
    assert updated["flagged"] is True
    assert updated["answer_revealed"] is True
    idea_blk = next(b for b in updated["blocks"] if b["type"] == "idea")
    assert "秩-零化度" in idea_blk["content"]
    assert os.path.isfile(q_svc.question_dir(first_id) / "question.json")


@pytest.mark.asyncio
async def test_concurrent_rounds_and_review_edits(tmp_path: Path) -> None:
    state = create_app(tmp_path, enable_watcher=False).state
    svc = state.question_service
    cid = state.course_service.create_course("测试")["id"]
    with state.db.session() as conn:
        conn.execute(
            "INSERT INTO chapters(id,course_id,chapter_number,title,updated_at) "
            "VALUES('ch',?,1,'代数','2026-12-30')", (cid,)
        )
        conn.execute(
            "INSERT INTO chapter_blocks(id,chapter_id,ord,block_type,content,meta_json,updated_at) "
            "VALUES('blk_ch','ch',0,'markdown','代数章节正文','{}','2026-12-30')"
        )

    def generate():
        return svc.generate_chapter_questions_stream(
            "ch", AppSettings(), count=2, question_types=["problem"],
            llm_override=FakeQuizAndChapterLLM(),
        )

    async def until(stream, event):
        async for name, data in stream:
            if name == event:
                return data
        pytest.fail(f"missing {event}")

    async for _ in generate():
        pass
    left, right = generate(), generate()
    await until(left, "plan")
    await until(right, "plan")
    q = (await until(left, "question_saved"))["question"]
    assert (await until(right, "question_saved"))["question"]["round_number"] == 3
    # A failed compaction must roll back the deletion in the same transaction.
    with state.db.session() as conn:
        conn.execute(
            "CREATE TRIGGER stop_repack BEFORE UPDATE OF round_number ON question_units "
            "BEGIN SELECT RAISE(ABORT, 'repack failed'); END"
        )
    with pytest.raises(sqlite3.IntegrityError, match="repack failed"):
        svc.delete_round("ch", 1)
    assert len(svc.list_questions(chapter_id="ch", round_number=1)) == 2
    with state.db.session() as conn:
        conn.execute("DROP TRIGGER stop_repack")
    svc.delete_round("ch", 1)
    svc.update_question(q["id"], idea_md="我的思路")
    left_done = await until(left, "done")
    right_done = await until(right, "done")
    assert (left_done["round_number"], right_done["round_number"]) == (1, 2)
    for number, result in enumerate((left_done, right_done), 1):
        assert result["count"] == 2
        for item in result["questions"]:
            disk = read_json(svc.question_dir(item["id"]) / "question.json")
            assert item["round_number"] == disk["round_number"] == number
    corrected = svc.get_question(q["id"])
    assert corrected["review"]["auto_fixed"] and not corrected["review"]["verified"]
    assert any(b["content"] == "我的思路" for b in corrected["blocks"])
    approved = next(x for x in left_done["questions"] if x["review"]["verified"])
    qid = approved["id"]
    assert svc.update_question(qid, idea_md="新笔记")["review"]["verified"]
    assert not svc.update_question(qid, stem_md="修改题干")["review"]["verified"]
    await svc._verify_question_batch(FakeQuizAndChapterLLM(), [approved])
    edited = svc.get_question(qid)
    assert not edited["review"]["verified"]
    assert any(b["content"] == "修改题干" for b in edited["blocks"])

    class Reviewer:
        async def complete(self, *args, **kwargs):
            if self.response is None:
                raise TimeoutError
            return json.dumps(self.response)

    yes = {"id": qid, "ok": True}
    for response in (None, [], [{"id": qid, "ok": False}], [yes, yes], [{"id": qid}]):
        reviewer = Reviewer()
        reviewer.response = response
        await svc._verify_question_batch(reviewer, [edited])
        review = svc.get_question(qid)["review"]
        assert review["verified"] is False
        assert "已通过" not in review["notes"]
    await left.aclose()
    await right.aclose()
    numbers = {item["id"]: item["round_number"] for item in svc.list_questions()}
    with state.db.session() as conn:
        conn.execute("DELETE FROM question_units")
    assert svc.refresh_from_disk()["imported_count"] == 4
    assert {item["id"]: item["round_number"] for item in svc.list_questions()} == numbers
    svc.questions_dir = tmp_path / "empty"
    assert svc.refresh_from_disk(prune_missing=False)["removed_count"] == 0
    assert len(svc.list_questions()) == 4
    assert svc.refresh_from_disk()["removed_count"] == 4


def test_same_filename_is_chapter_scoped(tmp_path: Path) -> None:
    fs = CourseFS(tmp_path)
    first = fs.write_chapter_html("course", 1, "a", "demo.html", "first")
    second = fs.write_chapter_html("course", 2, "b", "demo.html", "second")
    assert fs.read_html("course", "demo.html") is None
    assert fs.read_html("course", "demo.html", 2, "b") == "second"
    fs.delete_html("course", "demo.html", chapter_number=1, chapter_id="a")
    assert not first.exists() and second.exists()
    assert fs.read_html("course", "demo.html", 1, "a") is None


def test_external_question_edit_cleanup_and_export(tmp_path: Path) -> None:
    app = create_app(tmp_path, enable_watcher=False)
    svc = app.state.question_service
    cid = app.state.course_service.create_course("测试")["id"]
    client = TestClient(app)
    folder = svc.question_dir("abc")
    path = folder / "question.json"
    folder.mkdir()
    data = {
        "id": "abc", "title": "题目", "course_id": cid, "review": {"verified": True},
        "blocks": [
            {"type": "stem", "content": "原题"},
            {"type": "idea", "content": "思路"},
            {"type": "interactive", "content": "<html>chart</html>"},
        ],
    }
    path.write_text(json.dumps(data))
    assert svc.sync_question_file(path) == (True, None)
    assert (folder / "interactive.html").exists()
    data["blocks"] = [{"type": "stem", "content": "外部修改"}]
    path.write_text(json.dumps(data))
    result = client.post("/api/questions/refresh").json()
    assert result["updated_count"] == 1
    assert svc.sync_question_file(path) is None
    updated = result["questions"][0]
    assert [b["content"] for b in updated["blocks"]] == ["外部修改", "思路"]
    assert updated["review"]["verified"] is False
    assert not (folder / "interactive.html").exists()
    assert client.get("/api/questions/abc/html").status_code == 404
    svc.update_question("abc", interactive_html="<html>replacement</html>")
    assert (folder / "interactive.html").exists()
    svc.update_question("abc", interactive_html="")
    assert not (folder / "interactive.html").exists()
    assert svc.get_question_html("abc") is None
    assert client.post(
        "/api/questions/export", json={"scope": "selected", "question_ids": []}
    ).status_code == 422
    path.write_text('{"id": "abc",')
    assert not svc.sync_question_file(path)
    assert any(b["content"] == "思路" for b in svc.get_question("abc")["blocks"])
    assert client.delete(f"/api/courses/{cid}").is_success
    assert not folder.exists()


@pytest.mark.asyncio
async def test_replace_specific_round_atomically(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, enable_watcher=False)
    course_svc = app.state.course_service
    q_svc = app.state.question_service
    settings = AppSettings()

    c = course_svc.create_course("Matrix Analysis", "Linear algebra")
    with app.state.db.session() as conn:
        conn.execute(
            "INSERT INTO chapters(id, course_id, chapter_number, title, summary_md, status, "
            "updated_at) VALUES ('ch_rep', ?, 1, 'SVD', 'Singular value decomposition', 'ready', "
            "'2026-01-01')",
            (c["id"],),
        )
        conn.execute(
            "INSERT INTO chapter_blocks(id, chapter_id, ord, block_type, content, meta_json, "
            "updated_at) VALUES ("
            "'blk_rep', 'ch_rep', 0, 'markdown', 'SVD 正文', '{}', '2026-01-01')"
        )

    llm = FakeQuizAndChapterLLM()
    async for _ in q_svc.generate_chapter_questions_stream(
        chapter_id="ch_rep",
        settings=settings,
        difficulty_tier="easy",
        count=2,
        question_types=["choice", "problem"],
        llm_override=llm,
    ):
        pass
    async for _ in q_svc.generate_chapter_questions_stream(
        chapter_id="ch_rep",
        settings=settings,
        difficulty_tier="medium",
        count=1,
        question_types=["short_answer"],
        llm_override=llm,
    ):
        pass

    r1_before = q_svc.list_questions(chapter_id="ch_rep", round_number=1)
    r2_before = q_svc.list_questions(chapter_id="ch_rep", round_number=2)
    assert len(r1_before) == 2 and len(r2_before) == 1
    old_r1_ids = {q["id"] for q in r1_before}
    old_r1_folders = [q_svc.question_dir(qid) for qid in old_r1_ids]
    assert all(p.is_dir() for p in old_r1_folders)

    # Replace round 1 in-place while preserving round 2
    done_payload = None
    async for evt, data in q_svc.generate_chapter_questions_stream(
        chapter_id="ch_rep",
        settings=settings,
        difficulty_tier="hard",
        count=2,
        question_types=["problem", "essay"],
        replace_round_number=1,
        llm_override=llm,
    ):
        if evt == "done":
            done_payload = data

    assert done_payload is not None
    assert done_payload["round_number"] == 1
    r1_after = q_svc.list_questions(chapter_id="ch_rep", round_number=1)
    r2_after = q_svc.list_questions(chapter_id="ch_rep", round_number=2)
    assert len(r1_after) == 2
    assert {q["id"] for q in r1_after}.isdisjoint(old_r1_ids)
    assert [q["id"] for q in r2_after] == [q["id"] for q in r2_before]
    assert all(not p.exists() for p in old_r1_folders)
    assert [r["round_number"] for r in q_svc.get_chapter_rounds_summary("ch_rep")] == [1, 2]

