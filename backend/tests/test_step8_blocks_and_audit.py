"""Step 8 tests: strict block sanitizers, serial context, post-gen audit, block CRUD, width."""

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
from organon.services.chapter_service import (
    ChapterService,
    sanitize_code_content,
    sanitize_html_content,
    sanitize_markdown_content,
)
from organon.services.course_service import CourseService
from organon.storage.course_fs import CourseFS, read_json

POLLUTED_HTML = """```html
<!doctype html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><title>3D 映射</title></head>
<body><canvas id="c"></canvas><script>console.log('ok')</script></body>
</html>
```

### 交互与反馈设计
拖动画面即可旋转 3D 视角，观察单位立方体在矩阵作用下的形变。

---
**优化建议**：可修改自动旋转步长。
"""


class ContextTrackingPollutedLLM(BaseLLMProvider):
    """Records every prompt sent to stream() and deliberately emits polluted interactive HTML."""

    def __init__(self) -> None:
        self.stream_prompts: list[tuple[str, str]] = []

    async def complete(self, messages: list[LLMMessage], temperature: float = 0.3) -> str:
        sys_text = messages[0].content
        if "教材结构编排器" in sys_text:
            return json.dumps(
                [
                    {
                        "block_type": "markdown",
                        "short_title": "线性映射直觉",
                        "summary": "从基向量落点解释矩阵作为线性映射的坐标表示。",
                        "goal": "建立核心几何直觉",
                    },
                    {
                        "block_type": "code",
                        "short_title": "NumPy 秩与子空间验证",
                        "summary": "用三维非退化矩阵验证秩-零化度定理。",
                        "goal": "数值验证",
                        "language": "python",
                    },
                    {
                        "block_type": "interactive",
                        "short_title": "三维线性映射可视化",
                        "summary": "拖动滑杆调整 3x3 矩阵并实时观察立方体形变与核空间。",
                        "goal": "交互演示",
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
        self.stream_prompts.append((sys_text, user_text))
        if "HTML5" in sys_text:
            yield POLLUTED_HTML
        elif "源代码" in sys_text:
            yield (
                "```python\nimport numpy as np\n"
                "A = np.array([[2, 1, 0], [0, 3, -1], [1, 0, 2]])\n```\n"
            )
            yield "\n说明：以上代码构造了一个 3x3 非退化矩阵。"
        else:
            yield "## 线性映射直觉\n\n矩阵列向量即标准基的像：$\\mathbf{A}\\mathbf{e}_j$。"


def test_sanitizers_strip_fences_and_trailing_markdown() -> None:
    clean_html = sanitize_html_content(POLLUTED_HTML, title="三维线性映射可视化")
    assert clean_html.startswith("<!doctype html>")
    assert clean_html.endswith("</html>")
    assert "### 交互与反馈设计" not in clean_html
    assert "```" not in clean_html

    clean_code = sanitize_code_content(
        "```python\nimport numpy as np\nprint(np.eye(3))\n```\n\n这段代码打印单位阵。"
    )
    assert clean_code == "import numpy as np\nprint(np.eye(3))"

    clean_md = sanitize_markdown_content("```markdown\n## 标题\n\n$$\nA x = b\n```")
    assert not clean_md.startswith("```")
    assert clean_md.count("$$") == 2


@pytest.mark.asyncio
async def test_serial_context_sanitization_and_nested_interactive_items(tmp_path: Path) -> None:
    db = Database(tmp_path / "organon.db")
    init_db(db)
    course_fs = CourseFS(tmp_path / "courses")
    kb = KBService(db, tmp_path / "kb")
    course_svc = CourseService(db, course_fs, kb)
    chapter_svc = ChapterService(db, course_fs, kb, course_svc)
    llm = ContextTrackingPollutedLLM()

    course = course_svc.create_course("线性代数", brief="矩阵第一性原理")
    with db.session() as conn:
        conn.execute(
            """
            INSERT INTO chapters(
                id, course_id, chapter_number, title, summary_md, status, updated_at
            )
            VALUES (
                'ch01', ?, 1, '线性空间与四基本子空间', '理解矩阵即线性映射',
                'planned', '2026-12-30'
            )
            """,
            (course["id"],),
        )

    events: list[tuple[str, dict]] = []
    async for evt, data in chapter_svc.generate_chapter_stream(
        "ch01", AppSettings(), llm_override=llm
    ):
        events.append((evt, data))

    event_names = [e[0] for e in events]
    assert "plan" in event_names
    assert "audit" in event_names
    assert "done" in event_names

    # Verify serial context: block 2 saw block 1; block 3 saw block 1 & block 2
    assert len(llm.stream_prompts) == 3
    assert "线性映射直觉" in llm.stream_prompts[1][1]
    assert "NumPy 秩与子空间验证" in llm.stream_prompts[2][1]

    detail = chapter_svc.get_chapter_detail("ch01")
    assert detail is not None
    assert len(detail["blocks"]) == 3

    md_blk, code_blk, html_blk = detail["blocks"]
    assert md_blk["short_title"] == "线性映射直觉"
    assert "坐标表示" in md_blk["summary"]
    assert "```" not in code_blk["content"]
    assert "说明：" not in code_blk["content"]

    assert html_blk["short_title"] == "三维线性映射可视化"
    assert "### 交互与反馈设计" not in html_blk["content"]
    assert html_blk["content"].endswith("</html>")

    # Verify HTML file on disk is clean ASCII name and clean HTML5
    html_filename = str(html_blk["meta"]["html_filename"])
    assert html_filename.isascii()
    disk_html = course_fs.read_html(course["slug"], html_filename)
    assert disk_html is not None
    assert "### 交互与反馈设计" not in disk_html
    assert disk_html.endswith("</html>")

    # Verify course payload nests interactive_items inside chapter with Chinese short_title
    refreshed_course = course_svc.get_course(course["id"])
    assert refreshed_course is not None
    ch_summary = refreshed_course["chapters"][0]
    assert len(ch_summary["interactive_items"]) == 1
    item = ch_summary["interactive_items"][0]
    assert item["short_title"] == "三维线性映射可视化"
    assert item["html_filename"] == html_filename
    assert item["chapter_id"] == "ch01"


def test_audit_repairs_legacy_polluted_block(tmp_path: Path) -> None:
    db = Database(tmp_path / "organon.db")
    init_db(db)
    course_fs = CourseFS(tmp_path / "courses")
    kb = KBService(db, tmp_path / "kb")
    course_svc = CourseService(db, course_fs, kb)
    chapter_svc = ChapterService(db, course_fs, kb, course_svc)

    course = course_svc.create_course("线性代数", brief="测试修复")
    with db.session() as conn:
        conn.execute(
            """
            INSERT INTO chapters(
                id, course_id, chapter_number, title, summary_md, status, updated_at
            )
            VALUES ('ch01', ?, 1, '第一章', '概述', 'ready', '2026-12-30')
            """,
            (course["id"],),
        )
        conn.execute(
            """
            INSERT INTO chapter_blocks(
                id, chapter_id, ord, block_type, content, meta_json, updated_at
            )
            VALUES ('blk_html', 'ch01', 0, 'interactive', ?, ?, '2026-12-30')
            """,
            (
                POLLUTED_HTML,
                json.dumps(
                    {
                        "title": "R^3 线性映射可视化",
                        "html_filename": "ch01_blk_html.html",
                    },
                    ensure_ascii=False,
                ),
            ),
        )
    course_fs.write_html(course["slug"], "ch01_blk_html.html", POLLUTED_HTML)

    report = chapter_svc.audit_chapter_blocks("ch01")
    assert report["fixed"] == 1

    repaired_html = course_fs.read_html(course["slug"], "ch01_blk_html.html")
    assert repaired_html is not None
    assert "### 交互与反馈设计" not in repaired_html
    assert repaired_html.endswith("</html>")

    ch_path = course_fs.find_chapter_file(course["slug"], "ch01")
    assert ch_path is not None
    ch_json = read_json(ch_path)
    assert ch_json is not None
    assert "### 交互与反馈设计" not in ch_json["blocks"][0]["content"]


def test_block_crud_insert_edit_delete_and_content_width_setting(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path)
    with TestClient(app) as client:
        # 1. Settings content_width_pct persists
        res = client.patch(
            "/api/settings",
            json={"appearance": {"content_width_pct": 82}},
        )
        assert res.status_code == 200
        assert res.json()["settings"]["appearance"]["content_width_pct"] == 82

        # 2. Create course + chapter
        c_res = client.post("/api/courses", json={"title": "测试课程", "brief": "测试"})
        assert c_res.status_code == 200
        course_id = c_res.json()["id"]

        db = app.state.db
        with db.session() as conn:
            conn.execute(
                """
                INSERT INTO chapters(
                    id, course_id, chapter_number, title, summary_md, status, updated_at
                )
                VALUES ('ch_crud', ?, 1, '测试章节', '概述', 'ready', '2026-12-30')
                """,
                (course_id,),
            )

        # 3. Manual insert first block (markdown) at ord=0
        ins1 = client.post(
            "/api/chapters/ch_crud/blocks/insert",
            json={
                "after_ord": -1,
                "block_type": "markdown",
                "short_title": "第一块精讲",
                "prompt": "引入概念",
                "mode": "manual",
            },
        )
        assert ins1.status_code == 200
        assert "event: block_saved" in ins1.text

        detail = client.get("/api/chapters/ch_crud").json()
        assert len(detail["blocks"]) == 1
        b1_id = detail["blocks"][0]["id"]
        assert detail["blocks"][0]["short_title"] == "第一块精讲"

        # 4. Manual insert second block after first (after_ord=0 -> ord=1)
        ins2 = client.post(
            "/api/chapters/ch_crud/blocks/insert",
            json={
                "after_ord": 0,
                "block_type": "code",
                "short_title": "代码演示",
                "prompt": "Python 验算",
                "mode": "manual",
            },
        )
        assert ins2.status_code == 200
        detail2 = client.get("/api/chapters/ch_crud").json()
        assert len(detail2["blocks"]) == 2
        b2_id = detail2["blocks"][1]["id"]
        assert detail2["blocks"][1]["ord"] == 1

        # 5. PATCH block 2 -> switch type to interactive with polluted HTML; verify auto-clean
        patch_res = client.patch(
            f"/api/blocks/{b2_id}",
            json={
                "block_type": "interactive",
                "short_title": "三维演示盒",
                "summary": "可旋转立方体",
                "content": POLLUTED_HTML,
            },
        )
        assert patch_res.status_code == 200
        patched = patch_res.json()
        assert patched["block_type"] == "interactive"
        assert patched["short_title"] == "三维演示盒"
        assert "### 交互与反馈设计" not in patched["content"]
        assert patched["meta"].get("html_filename")

        # Verify course returns nested interactive item
        course_data = client.get(f"/api/courses/{course_id}").json()
        items = course_data["chapters"][0]["interactive_items"]
        assert len(items) == 1
        assert items[0]["short_title"] == "三维演示盒"

        # 6. DELETE block 2 -> removes interactive item & keeps block 1 at ord=0
        del_res = client.delete(f"/api/blocks/{b2_id}")
        assert del_res.status_code == 200
        assert del_res.json()["deleted"] is True

        detail3 = client.get("/api/chapters/ch_crud").json()
        assert len(detail3["blocks"]) == 1
        assert detail3["blocks"][0]["id"] == b1_id
        assert detail3["blocks"][0]["ord"] == 0

        course_after_del = client.get(f"/api/courses/{course_id}").json()
        assert course_after_del["chapters"][0]["interactive_items"] == []
