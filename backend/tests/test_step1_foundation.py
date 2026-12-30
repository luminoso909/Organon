"""Step 1 tests: SQLite schema, FTS5, sqlite-vec, atomic CourseFS, settings & health."""

from __future__ import annotations

import json
import struct
from pathlib import Path

from fastapi.testclient import TestClient

from organon.db.connection import Database
from organon.db.schema import ensure_vec_table, init_db
from organon.main import create_app
from organon.storage.course_fs import CourseFS, read_json

EXPECTED_TABLES = {
    "source_documents",
    "doc_chunks",
    "doc_chunks_fts",
    "courses",
    "chapters",
    "chapter_blocks",
    "idea_annotations",
    "question_units",
    "app_settings",
}


def test_schema_and_fts_and_vec(tmp_path: Path) -> None:
    db = Database(tmp_path / "organon.db")
    init_db(db)

    with db.session() as conn:
        rows = conn.execute(
            "SELECT name FROM sqlite_master WHERE type IN ('table', 'virtual table')"
        ).fetchall()
        names = {r["name"] for r in rows}
    assert EXPECTED_TABLES.issubset(names)

    # Verify FTS5 trigger syncs inserted chunks
    with db.session() as conn:
        conn.execute(
            """
            INSERT INTO source_documents(id, title, file_path, parser_type, status, created_at)
            VALUES ('doc1', 'Linear Algebra', '/tmp/la.pdf', 'pymupdf', 'ready', '2026-12-30')
            """
        )
        conn.execute(
            """
            INSERT INTO doc_chunks(
                id, doc_id, chunk_index, page_start, page_end, heading_path, content
            )
            VALUES (
                'c1', 'doc1', 0, 1, 1, 'Ch1',
                'Eigenvalues and eigenvectors of Hermitian matrices'
            )
            """
        )
        hits = conn.execute(
            "SELECT chunk_id FROM doc_chunks_fts WHERE doc_chunks_fts MATCH 'Hermitian'"
        ).fetchall()
    assert [h["chunk_id"] for h in hits] == ["c1"]

    # Verify sqlite-vec virtual table when extension is loaded
    if db.vec_available:
        assert ensure_vec_table(db, 4) is True
        vec = struct.pack("4f", 1.0, 0.0, 0.0, 0.0)
        with db.session() as conn:
            conn.execute(
                "INSERT INTO doc_chunks_vec(chunk_id, embedding) VALUES (?, ?)",
                ("c1", vec),
            )
            found = conn.execute(
                "SELECT chunk_id, distance FROM doc_chunks_vec "
                "WHERE embedding MATCH ? AND k = 1",
                (vec,),
            ).fetchall()
        assert len(found) == 1
        assert found[0]["chunk_id"] == "c1"


def test_course_fs_atomic_layout(tmp_path: Path) -> None:
    fs = CourseFS(tmp_path / "courses")
    root = fs.ensure_course_layout("linear-algebra", "course-1", "Linear Algebra")
    assert (root / "chapters").is_dir()
    assert (root / "questions").is_dir()
    assert (root / "ideas").is_dir()
    assert not (root / "html").exists()
    assert (root / "ORGANON_WORKSPACE.md").is_file()

    fs.write_course_meta("linear-algebra", {"id": "course-1", "title": "Linear Algebra"})
    assert read_json(root / "course.json")["title"] == "Linear Algebra"

    ch_path = fs.write_chapter(
        "linear-algebra",
        {"id": "ch1", "chapter_number": 1, "title": "Vector Spaces", "blocks": []},
    )
    assert ch_path.parent.name == "ch01_ch1"
    assert ch_path.name == "chapter.json"
    assert ch_path.parent.name.isascii()
    assert read_json(ch_path)["id"] == "ch1"

    html_path = fs.write_chapter_html(
        "linear-algebra", 1, "ch1", "demo.html", "<h1>Hello Organon</h1>"
    )
    assert html_path.parent.parent.name == "ch01_ch1"
    assert fs.list_html_files("linear-algebra") == ["demo.html"]
    assert "Hello Organon" in (
        fs.read_html("linear-algebra", "demo.html", chapter_number=1, chapter_id="ch1") or ""
    )


def test_settings_and_about_never_leak_api_keys(tmp_path: Path, monkeypatch) -> None:
    secret_value = "sk-test-secret-must-never-leak-123456"
    monkeypatch.setenv("DEEPSEEK_API_KEY", secret_value)
    app = create_app(data_dir=tmp_path)
    client = TestClient(app)

    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    res = client.get("/api/settings")
    assert res.status_code == 200
    body = res.text
    assert secret_value not in body
    data = res.json()
    deepseek_status = next(p for p in data["provider_status"] if p["id"] == "deepseek")
    assert deepseek_status["api_key_configured"] is True

    # Persist appearance update
    appearance = data["settings"]["appearance"]
    appearance["preset_id"] = "editorial"
    appearance["light"]["accent"] = "#C96442"
    patched = client.patch("/api/settings", json={"appearance": appearance})
    assert patched.status_code == 200
    assert patched.json()["settings"]["appearance"]["preset_id"] == "editorial"

    # Confirm DB does not contain secret value
    with app.state.db.session() as conn:
        raw = conn.execute("SELECT value_json FROM app_settings").fetchone()["value_json"]
    assert secret_value not in raw
    assert json.loads(raw)["appearance"]["light"]["accent"] == "#C96442"

    # Direct API key saved to local secrets file, masked in responses, never in SQLite DB
    direct_key = "sk-direct-local-secret-99887766"
    saved_key = client.put(
        "/api/settings/providers/deepseek/api-key",
        json={"api_key": direct_key},
    )
    assert saved_key.status_code == 200
    assert direct_key not in saved_key.text
    ds_after = next(p for p in saved_key.json()["provider_status"] if p["id"] == "deepseek")
    assert ds_after["api_key_configured"] is True
    assert ds_after["key_source"] == "direct"
    assert ds_after["masked_key"] == "sk-d...7766"
    assert (tmp_path / "provider_secrets.json").is_file()

    with app.state.db.session() as conn:
        raw_after = conn.execute("SELECT value_json FROM app_settings").fetchone()["value_json"]
    assert direct_key not in raw_after

    # Clearing direct key falls back cleanly
    cleared = client.put("/api/settings/providers/deepseek/api-key", json={"api_key": ""})
    assert cleared.status_code == 200
    ds_cleared = next(p for p in cleared.json()["provider_status"] if p["id"] == "deepseek")
    assert ds_cleared["key_source"] == "env"
    assert ds_cleared["masked_key"] == ""

    about = client.get("/api/about")
    assert about.status_code == 200
    assert about.json()["name"] == "Organon"

def test_secrets_delete_and_corrupt_file(tmp_path: Path) -> None:
    client = TestClient(create_app(tmp_path, enable_watcher=False))
    for provider in ("deepseek", "openai"):
        url = f"/api/settings/providers/{provider}/api-key"
        assert client.put(url, json={"api_key": "dummy-" + provider}).is_success
    from organon.models.settings import AppSettings

    models = AppSettings().models.model_dump()
    models["providers"].pop()
    assert client.patch("/api/settings", json={"models": models}).is_success
    path = tmp_path / "provider_secrets.json"
    assert json.loads(path.read_text()) == {"deepseek": "dummy-deepseek"}
    path.write_text("{broken")
    resp = client.put("/api/settings/providers/deepseek/api-key", json={"api_key": "new"})
    assert resp.status_code == 500
    assert "provider_secrets.json" in resp.json()["detail"]
    assert path.read_text() == "{broken"


def test_static_boundary(tmp_path: Path, monkeypatch) -> None:
    from organon.config import AppConfig

    cfg = AppConfig.from_env(tmp_path)
    cfg.static_dir = tmp_path / "static"
    cfg.static_dir.mkdir()
    (cfg.static_dir / "index.html").write_text("app")
    private = tmp_path / "private.txt"
    private.write_text("private")
    (cfg.static_dir / "outside").symlink_to(private)
    monkeypatch.setattr(AppConfig, "from_env", lambda **kw: cfg)
    client = TestClient(create_app(tmp_path, enable_watcher=False))
    assert client.get("/outside").status_code == 404
    assert client.get("/course/1").text == "app"


def test_avatar_failed_save_preserves_previous_file(tmp_path: Path, monkeypatch) -> None:
    client = TestClient(create_app(tmp_path, enable_watcher=False), raise_server_exceptions=False)
    url = "/api/settings/profile/avatar"
    assert client.post(url, files={"file": ("a.png", b"original")}).status_code == 200

    def fail(*args):
        raise OSError("DB failure")

    monkeypatch.setattr("organon.routers.settings.save_settings", fail)
    assert client.post(url, files={"file": ("b.png", b"replacement")}).status_code == 500
    assert client.get(url).content == b"original"
    assert len(list(tmp_path.rglob("avatar_*.png"))) == 1


def test_upgrade_before_question_index(tmp_path: Path) -> None:
    db = Database(tmp_path / "old.db")
    with db.session() as conn:
        conn.execute(
            "CREATE TABLE question_units (id TEXT PRIMARY KEY, course_id TEXT, chapter_id TEXT, "
            "difficulty TEXT, status TEXT, flagged INTEGER)"
        )
        conn.execute("INSERT INTO question_units(id) VALUES ('legacy')")
    init_db(db)
    init_db(db)
    with db.session() as conn:
        assert tuple(conn.execute(
            "SELECT round_number, question_type, title FROM question_units WHERE id='legacy'"
        ).fetchone()) == (1, "problem", "")
        cols = conn.execute("PRAGMA index_info(idx_questions_filter)").fetchall()
        assert "round_number" in {col["name"] for col in cols}
