"""Tests for General path settings, ASCII folder naming, missing-folder errors, and 3 refreshes."""

from __future__ import annotations

import shutil
from pathlib import Path

from fastapi.testclient import TestClient

from organon.main import create_app
from organon.storage.course_fs import atomic_write_json


def test_ascii_naming_missing_folder_errors_and_three_refreshes(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv("ORGANON_DISABLE_OS_OPEN", "1")
    app = create_app(data_dir=tmp_path, enable_watcher=False)
    client = TestClient(app)

    # 1. Verify General default paths & hot update
    s_init = client.get("/api/settings").json()
    assert s_init["settings"]["general"]["courses_dir"] == str((tmp_path / "courses").resolve())
    assert s_init["settings"]["general"]["kb_dir"] == str((tmp_path / "kb").resolve())
    assert s_init["settings"]["general"]["questions_dir"] == str((tmp_path / "questions").resolve())

    custom_courses = tmp_path / "custom_courses"
    custom_kb = tmp_path / "custom_kb"
    custom_q = tmp_path / "custom_questions"
    patched = client.patch(
        "/api/settings",
        json={
            "general": {
                "courses_dir": str(custom_courses),
                "kb_dir": str(custom_kb),
                "questions_dir": str(custom_q),
            }
        },
    )
    assert patched.status_code == 200
    assert custom_courses.is_dir() and custom_kb.is_dir() and custom_q.is_dir()

    # 2. Chinese course title -> strictly ASCII folder on disk, Chinese title displayed in app
    course = client.post(
        "/api/courses",
        json={"title": "矩阵代数与泛函分析", "brief": "测试纯 ASCII 目录"},
    ).json()
    assert course["title"] == "矩阵代数与泛函分析"
    assert course["slug"].isascii()
    assert course["slug"].startswith("course_")
    course_dir = custom_courses / course["slug"]
    assert course_dir.is_dir()

    # Open existing course folder succeeds
    open_ok = client.post(
        "/api/fs/open", json={"resource_type": "course", "resource_id": course["id"]}
    )
    assert open_ok.status_code == 200
    assert open_ok.json()["path"] == str(course_dir)

    # 3. Upload Chinese KB doc -> strictly ASCII folder kb_<id>
    cat = client.post("/api/kb/categories", json={"name": "数学"}).json()
    doc = client.post(
        "/api/kb/upload",
        files={
            "file": (
                "矩阵论讲义.md",
                "# 谱定理\n\nHermitian matrix".encode(),
                "text/plain",
            )
        },
        data={"category_id": cat["id"]},
    ).json()
    assert doc["title"] == "矩阵论讲义"
    doc_dir = Path(doc["local_path"])
    assert doc_dir.name.isascii() and doc_dir.name.startswith("kb_")
    assert doc_dir.is_dir()

    # 4. Create a question folder on disk -> refresh questions imports it -> open succeeds
    q_dir = custom_q / "q_abc12345"
    atomic_write_json(
        q_dir / "question.json",
        {
            "id": "abc12345",
            "course_id": course["id"],
            "chapter_number": 1,
            "difficulty": "hard",
            "status": "todo",
            "blocks": [{"type": "stem", "content": "Prove spectral theorem"}],
        },
    )
    q_refresh = client.post("/api/questions/refresh")
    assert q_refresh.status_code == 200
    assert q_refresh.json()["imported_count"] == 1
    assert len(q_refresh.json()["questions"]) == 1

    q_open_ok = client.post(
        "/api/fs/open", json={"resource_type": "question", "resource_id": "abc12345"}
    )
    assert q_open_ok.status_code == 200

    # 5. Simulate user manually deleting folders WITHOUT clicking refresh -> operations MUST error!
    shutil.rmtree(course_dir)
    shutil.rmtree(doc_dir)
    shutil.rmtree(q_dir)

    assert (
        client.post(
            "/api/fs/open", json={"resource_type": "course", "resource_id": course["id"]}
        ).status_code
        == 404
    )
    assert (
        client.patch(f"/api/courses/{course['id']}", json={"brief": "try edit"}).status_code == 404
    )
    assert (
        client.post(
            "/api/fs/open", json={"resource_type": "kb", "resource_id": doc["id"]}
        ).status_code
        == 404
    )
    assert (
        client.patch(
            f"/api/kb/documents/{doc['id']}/category", json={"category_id": None}
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/fs/open", json={"resource_type": "question", "resource_id": "abc12345"}
        ).status_code
        == 404
    )

    # 6. Click each of the 3 refresh buttons -> missing entries cleanly pruned
    r_q = client.post("/api/questions/refresh").json()
    assert r_q["removed_count"] == 1 and r_q["questions"] == []

    r_kb = client.post("/api/kb/refresh").json()
    assert r_kb["removed_count"] == 1 and r_kb["documents"] == []

    r_c = client.post("/api/courses/refresh").json()
    assert r_c["removed_count"] == 1 and r_c["courses"] == []
