"""Step 14 (v1.1) regression tests: EPUB parsing, doc viewer, quiz guard, JSON/MD."""

from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from organon.main import create_app
from organon.providers.llm import extract_json_payload
from organon.services.chapter_service import sanitize_markdown_content


def _build_minimal_epub_bytes(title: str = "线性代数讲义") -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("mimetype", "application/epub+zip")
        zf.writestr(
            "META-INF/container.xml",
            """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>""",
        )
        zf.writestr(
            "OEBPS/content.opf",
            f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>{title}</dc:title>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>""",
        )
        zf.writestr(
            "OEBPS/toc.ncx",
            """<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="n1" playOrder="1">
      <navLabel><text>第一章 向量空间</text></navLabel>
      <content src="ch1.xhtml"/>
    </navPoint>
    <navPoint id="n2" playOrder="2">
      <navLabel><text>第二章 特征值分解</text></navLabel>
      <content src="ch2.xhtml"/>
    </navPoint>
  </navMap>
</ncx>""",
        )
        zf.writestr(
            "OEBPS/ch1.xhtml",
            """<html xmlns="http://www.w3.org/1999/xhtml"><body>
<h1>第一章 向量空间</h1>
<p>向量空间在加法与数乘下封闭，这是线性代数的核心公理体系。</p>
</body></html>""",
        )
        zf.writestr(
            "OEBPS/ch2.xhtml",
            """<html xmlns="http://www.w3.org/1999/xhtml"><body>
<h1>第二章 特征值分解</h1>
<p>对于非退化实对称矩阵，总存在正交矩阵将其对角化。</p>
</body></html>""",
        )
    return buf.getvalue()


def test_epub_upload_and_document_viewer_endpoints(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, enable_watcher=False)
    with TestClient(app) as client:
        cat = client.post("/api/kb/categories", json={"name": "电子书测试"}).json()
        epub_bytes = _build_minimal_epub_bytes("测试电子书")
        resp = client.post(
            "/api/kb/upload",
            files={"file": ("demo_book.epub", epub_bytes, "application/epub+zip")},
            data={"category_id": cat["id"]},
        )
        assert resp.status_code == 200, resp.text
        doc = resp.json()
        assert doc["parser_type"] == "epub"
        assert doc["file_ext"] == ".epub"
        assert doc["page_count"] == 2
        assert doc["chunk_count"] >= 1
        assert len(doc["toc"]) == 2
        assert doc["toc"][0]["title"] == "第一章 向量空间"

        # Content viewer endpoint
        content_resp = client.get(f"/api/kb/documents/{doc['id']}/content")
        assert content_resp.status_code == 200
        cdata = content_resp.json()
        assert cdata["has_original_file"] is True
        assert "向量空间" in cdata["markdown"]
        assert "特征值分解" in cdata["markdown"]

        # Original file endpoint
        file_resp = client.get(f"/api/kb/documents/{doc['id']}/file")
        assert file_resp.status_code == 200
        assert file_resp.content == epub_bytes


def test_questions_require_chapter_blocks(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, enable_watcher=False)
    with TestClient(app) as client:
        course = client.post(
            "/api/courses",
            json={"title": "文学评论测试", "brief": "测试前置校验", "mounted_category_ids": []},
        ).json()
        with app.state.db.session() as conn:
            conn.execute(
                """
                INSERT INTO chapters(
                    id, course_id, chapter_number, title, summary_md, status, updated_at
                )
                VALUES (
                    'ch_empty', ?, 1, '叙事视角', '探讨叙事视角与焦点化', 'planned', '2026-12-30'
                )
                """,
                (course["id"],),
            )

        resp = client.post(
            "/api/chapters/ch_empty/questions/generate",
            json={"difficulty": "medium", "count": 5, "question_types": ["choice"]},
        )
        assert resp.status_code == 400
        assert "必须先生成本章文档" in resp.json()["detail"]


def test_json_and_markdown_sanitization_resilience() -> None:
    noisy = (
        '以下是规划结果：\n```json\n'
        '{"blocks": [{"block_type": "markdown", "short_title": "导论",}],}\n'
        '```\n希望有帮助！'
    )
    parsed = extract_json_payload(noisy)
    assert isinstance(parsed, dict)
    assert parsed["blocks"][0]["short_title"] == "导论"

    unclosed_fence = "```markdown\n## 第一节 文本细读\n\n这里是一段文学评论正文。"
    cleaned = sanitize_markdown_content(unclosed_fence)
    assert cleaned.startswith("## 第一节 文本细读")
    assert "```markdown" not in cleaned


def test_clear_chapter_content_resets_to_planned(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path, enable_watcher=False)
    with TestClient(app) as client:
        course = client.post(
            "/api/courses",
            json={"title": "文学评论", "brief": "章节重置测试", "mounted_category_ids": []},
        ).json()
        with app.state.db.session() as conn:
            conn.execute(
                """
                INSERT INTO chapters(
                    id, course_id, chapter_number, title, summary_md, status, updated_at
                )
                VALUES (
                    'ch_clear', ?, 2, '成长与回归', '本章规划概述保留', 'ready', '2026-12-30'
                )
                """,
                (course["id"],),
            )
            conn.execute(
                """
                INSERT INTO chapter_blocks(
                    id, chapter_id, ord, block_type, content, meta_json, updated_at
                )
                VALUES ('blk_c1', 'ch_clear', 0, 'interactive', '<html></html>',
                        '{"html_filename":"ch02_demo.html"}', '2026-12-30')
                """
            )

        # Also create chapter directory & HTML on disk to verify full cleanup
        ch_dir = app.state.course_fs.chapter_dir(course["slug"], 2, "ch_clear")
        (ch_dir / "html").mkdir(parents=True, exist_ok=True)
        (ch_dir / "chapter.json").write_text('{"id": "ch_clear"}', encoding="utf-8")
        (ch_dir / "html" / "ch02_demo.html").write_text("<html></html>", encoding="utf-8")

        personal = ch_dir / "html" / "ch02_personal.html"
        personal.write_text("private")
        notes = ch_dir / "my-notes.md"
        notes.write_text("keep")
        resp = client.delete("/api/chapters/ch_clear/content")
        assert notes.read_text() == "keep"
        assert resp.status_code == 200
        body = resp.json()
        assert body["cleared"] is True
        ch = body["chapter"]
        assert ch["status"] == "planned"
        assert ch["blocks"] == []
        assert ch["title"] == "成长与回归"
        assert ch["summary_md"] == "本章规划概述保留"
        assert not (ch_dir / "html" / "ch02_demo.html").exists()
        assert personal.read_text() == "private"
        assert (ch_dir / "chapter.json").exists()
        reinit = json.loads((ch_dir / "chapter.json").read_text(encoding="utf-8"))
        assert reinit["status"] == "planned"
        assert reinit["blocks"] == []


def test_library_zotero_unpack_rename_and_stale_detection(tmp_path: Path) -> None:
    app_data = tmp_path / "organon_data"
    zotero_storage = tmp_path / "Zotero" / "storage"
    (zotero_storage / "A1B2C3").mkdir(parents=True)
    (zotero_storage / "D4E5F6").mkdir(parents=True)
    md_file = zotero_storage / "A1B2C3" / "reading_notes.md"
    md_file.write_text("# 矩阵分解笔记\n\n奇异值分解的核心直觉。", encoding="utf-8")
    epub_file = zotero_storage / "D4E5F6" / "sample.epub"
    epub_file.write_bytes(_build_minimal_epub_bytes("Zotero电子书"))
    # Unsupported file should be ignored
    (zotero_storage / "D4E5F6" / "ignore.bin").write_bytes(b"\x00\x01")

    app = create_app(data_dir=app_data, enable_watcher=False)
    with TestClient(app) as client:
        # Initially empty
        init_state = client.get("/api/library").json()
        assert init_state["folders"] == []
        assert init_state["items"] == []

        # Link nested Zotero storage folder -> flattened items
        added = client.post(
            "/api/library/folders",
            json={"path": str(zotero_storage), "name": "Zotero"},
        )
        assert added.status_code == 200, added.text
        state = added.json()
        assert len(state["folders"]) == 1
        assert len(state["items"]) == 2
        md_item = next(it for it in state["items"] if it["file_ext"] == ".md")
        assert md_item["exists"] is True

        # Rename display name in Organon without touching disk filename
        renamed = client.patch(
            f"/api/library/items/{md_item['id']}",
            json={"display_name": "SVD 精读笔记"},
        )
        assert renamed.status_code == 200
        assert renamed.json()["display_name"] == "SVD 精读笔记"
        assert md_file.is_file()

        # Read content
        content_resp = client.get(f"/api/library/items/{md_item['id']}/content")
        assert content_resp.status_code == 200
        assert "奇异值分解" in content_resp.json()["markdown"]

        # Move/remove original file -> item marked invalid & clicking returns 410
        md_file.unlink()
        stale_state = client.get("/api/library").json()
        stale_item = next(it for it in stale_state["items"] if it["id"] == md_item["id"])
        assert stale_item["exists"] is False
        gone_resp = client.get(f"/api/library/items/{md_item['id']}/content")
        assert gone_resp.status_code == 410
        assert "文件已失效" in gone_resp.json()["detail"]


def test_about_no_personal_info_and_unified_data_root(tmp_path: Path) -> None:
    app = create_app(data_dir=tmp_path / "base", enable_watcher=False)
    with TestClient(app) as client:
        about = client.get("/api/about").json()
        assert about["version"] == "0.1"
        assert "data_dir" not in about
        assert about["license"] == "MIT License"
        assert "FastAPI" in about["dependencies"]

        new_root = tmp_path / "unified_root"
        patched = client.patch(
            "/api/settings",
            json={"general": {"data_root": str(new_root)}},
        )
        assert patched.status_code == 200, patched.text
        gen = patched.json()["settings"]["general"]
        assert gen["data_root"] == str(new_root.resolve())
        assert gen["courses_dir"] == str((new_root / "courses").resolve())
        assert gen["kb_dir"] == str((new_root / "kb").resolve())
        assert gen["questions_dir"] == str((new_root / "questions").resolve())
        assert gen["library_dir"] == str((new_root / "library").resolve())
        assert (new_root / "library").is_dir()


def test_allowed_block_types_normalization() -> None:
    from organon.services.chapter_service import normalize_allowed_block_types

    assert normalize_allowed_block_types(None) == ["markdown", "code", "interactive"]
    assert normalize_allowed_block_types([]) == ["markdown", "code", "interactive"]
    assert normalize_allowed_block_types(["markdown", "unknown", "markdown"]) == ["markdown"]
    assert normalize_allowed_block_types(["interactive", "code"]) == ["interactive", "code"]
