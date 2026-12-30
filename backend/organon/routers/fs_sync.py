"""Local folder opener, missing-folder guards, and course/KB disk refresh endpoints."""

from __future__ import annotations

import json
import os
import platform
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from organon.db.connection import Database
from organon.kb.retriever import KBService
from organon.services.course_service import CourseService
from organon.services.question_service import QuestionService
from organon.storage.course_fs import (
    CourseFS,
    ResourceDirectoryMissingError,
    read_json,
)
from organon.storage.watcher import sync_chapter_file_to_db

router = APIRouter(prefix="/api", tags=["fs-sync"])


class OpenFolderRequest(BaseModel):
    resource_type: Literal[
        "course",
        "chapter",
        "chapter_html",
        "kb",
        "question",
        "courses_root",
        "kb_root",
        "questions_root",
    ]
    resource_id: str | None = None
    course_id: str | None = None
    chapter_id: str | None = None
    filename: str | None = None


def _open_in_os_file_manager(path: Path) -> None:
    system = platform.system()
    if system == "Darwin":
        subprocess.Popen(["open", str(path)])
    elif system == "Windows":
        os.startfile(str(path))  # type: ignore[attr-defined]
    else:
        subprocess.Popen(["xdg-open", str(path)])


@router.post("/fs/open")
async def open_local_folder(payload: OpenFolderRequest, request: Request) -> dict[str, object]:
    cfg = request.app.state.config
    course_svc: CourseService = request.app.state.course_service
    course_fs: CourseFS = request.app.state.course_fs
    kb: KBService = request.app.state.kb
    q_svc: QuestionService = request.app.state.question_service
    db: Database = request.app.state.db

    target: Path | None = None
    allow_file = False
    rtype = payload.resource_type
    rid = (payload.resource_id or "").strip()

    if rtype == "courses_root":
        target = cfg.courses_dir
    elif rtype == "kb_root":
        target = cfg.kb_dir
    elif rtype == "questions_root":
        target = cfg.questions_dir
    elif rtype == "course":
        if not rid:
            raise HTTPException(status_code=400, detail="缺少课程 ID")
        course = course_svc.require_course_folder(rid)
        target = course_fs.course_dir(course["slug"])
    elif rtype == "chapter":
        ch_id = (payload.chapter_id or rid).strip()
        if not ch_id:
            raise HTTPException(status_code=400, detail="缺少章节 ID")
        with db.session() as conn:
            ch_row = conn.execute(
                "SELECT id, course_id, chapter_number FROM chapters WHERE id = ?",
                (ch_id,),
            ).fetchone()
        if ch_row is None:
            raise HTTPException(status_code=404, detail="章节不存在")
        course = course_svc.require_course_folder(str(ch_row["course_id"]))
        ch_dir = course_fs.chapter_dir(
            course["slug"], int(ch_row["chapter_number"]), str(ch_row["id"])
        )
        ch_dir.mkdir(parents=True, exist_ok=True)
        target = ch_dir
    elif rtype == "chapter_html":
        cid = (payload.course_id or "").strip()
        fname = (payload.filename or "").strip()
        if not cid or not fname:
            raise HTTPException(status_code=400, detail="缺少课程 ID 或 HTML 文件名")
        course = course_svc.require_course_folder(cid)
        ch_id = (payload.chapter_id or "").strip() or None
        ch_num: int | None = None
        for ch in course["chapters"]:
            if ch_id and ch["id"] == ch_id:
                ch_num = int(ch["chapter_number"])
                break
            if any(it.get("html_filename") == fname for it in ch.get("interactive_items", [])):
                ch_id = str(ch["id"])
                ch_num = int(ch["chapter_number"])
                break
        target = course_fs.resolve_html_path(
            course["slug"],
            fname,
            chapter_number=ch_num,
            chapter_id=ch_id,
            migrate_if_legacy=True,
        )
        allow_file = True
        if target is None or not target.is_file():
            raise ResourceDirectoryMissingError(
                f"章节交互 HTML 文件不存在：{fname}，请先刷新课程或重新生成交互块。"
            )
    elif rtype == "kb":
        if not rid:
            raise HTTPException(status_code=400, detail="缺少知识库文档 ID")
        target = kb.require_doc_dir(rid)
    elif rtype == "question":
        if not rid:
            raise HTTPException(status_code=400, detail="缺少题目 ID")
        target = q_svc.find_question_folder(rid)
        if target is None or not target.is_dir():
            raise ResourceDirectoryMissingError(
                f"题目 {rid} 对应的本地文件夹不存在，请先点击题库刷新按钮同步。"
            )

    if target is None or (not target.is_file() if allow_file else not target.is_dir()):
        raise ResourceDirectoryMissingError(
            f"本地路径不存在：{target}，请先点击刷新按钮同步或检查常规路径设置。"
        )

    if not os.environ.get("ORGANON_DISABLE_OS_OPEN"):
        _open_in_os_file_manager(target)
    return {"ok": True, "path": str(target)}


@router.post("/courses/refresh")
async def refresh_courses_from_disk(request: Request) -> dict[str, Any]:
    """Scan courses_dir, prune missing courses, import/sync existing course folders."""
    db: Database = request.app.state.db
    course_fs: CourseFS = request.app.state.course_fs
    course_svc: CourseService = request.app.state.course_service

    course_fs.courses_dir.mkdir(parents=True, exist_ok=True)
    removed = 0
    imported = 0
    updated = 0

    with db.session() as conn:
        db_courses = conn.execute("SELECT id, slug FROM courses").fetchall()

    # 1. Remove courses whose local folder no longer exists
    for row in db_courses:
        if not course_fs.course_dir(row["slug"]).is_dir():
            with db.session() as conn:
                conn.execute("DELETE FROM courses WHERE id = ?", (row["id"],))
            removed += 1

    # 2. Scan folders on disk for course.json and chapters/*/chapter.json (or legacy *.json)
    now = datetime.now(UTC).isoformat()
    for sub in sorted(course_fs.courses_dir.iterdir()):
        if not sub.is_dir() or sub.name.startswith("."):
            continue
        meta_file = sub / "course.json"
        if not meta_file.is_file():
            continue
        try:
            data = read_json(meta_file)
        except Exception:
            continue
        if not isinstance(data, dict) or not data.get("id") or not data.get("title"):
            continue

        cid = str(data["id"])
        slug = sub.name
        title = str(data["title"]).strip()
        brief = str(data.get("brief", ""))
        overview_md = str(data.get("overview_md", ""))
        cat_ids = data.get("mounted_category_ids", [])
        tags = data.get("tags", [])
        difficulty = course_svc._normalize_difficulty(str(data.get("difficulty", "intermediate")))
        c_settings = data.get("settings", {})
        outline_status = str(data.get("outline_status", "draft"))
        created_at = str(data.get("created_at") or now)
        updated_at = str(data.get("updated_at") or now)

        with db.session() as conn:
            exists = conn.execute("SELECT id FROM courses WHERE id = ?", (cid,)).fetchone()
            if exists is None:
                conn.execute(
                    """
                    INSERT INTO courses(
                        id, slug, title, brief, overview_md, mounted_doc_ids_json,
                        mounted_category_ids_json, tags_json, difficulty, settings_json,
                        outline_status, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        cid,
                        slug,
                        title,
                        brief,
                        overview_md,
                        json.dumps(cat_ids, ensure_ascii=False),
                        json.dumps(tags, ensure_ascii=False),
                        difficulty,
                        json.dumps(c_settings, ensure_ascii=False),
                        outline_status,
                        created_at,
                        updated_at,
                    ),
                )
                for idx, ch in enumerate(data.get("chapters", []), start=1):
                    if isinstance(ch, dict) and ch.get("id"):
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO chapters(
                                id, course_id, chapter_number, title, summary_md, status, updated_at
                            )
                            VALUES (?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                str(ch["id"]),
                                cid,
                                int(ch.get("chapter_number", idx)),
                                str(ch.get("title", f"第 {idx} 章")),
                                str(ch.get("summary_md", "")),
                                str(ch.get("status", "planned")),
                                str(ch.get("updated_at") or now),
                            ),
                        )
                imported += 1
            else:
                conn.execute(
                    """
                    UPDATE courses
                    SET slug = ?, title = ?, brief = ?, overview_md = ?,
                        outline_status = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (slug, title, brief, overview_md, outline_status, updated_at, cid),
                )
                updated += 1

        chapters_dir = sub / "chapters"
        if chapters_dir.is_dir():
            ch_files = list(sorted(chapters_dir.glob("*/chapter.json"))) + list(
                sorted(chapters_dir.glob("*.json"))
            )
            for ch_file in ch_files:
                try:
                    sync_chapter_file_to_db(db, ch_file)
                except Exception:
                    continue

    return {
        "courses": course_svc.list_courses(),
        "removed_count": removed,
        "imported_count": imported,
        "updated_count": updated,
    }


@router.post("/kb/refresh")
async def refresh_kb_from_disk(request: Request) -> dict[str, Any]:
    kb: KBService = request.app.state.kb
    return kb.refresh_from_disk()
