"""Local folder opener, missing-folder guards, and course/KB disk refresh endpoints."""

from __future__ import annotations

import asyncio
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
from organon.storage.watcher import sync_chapter_file_to_db, sync_course_file_to_db

router = APIRouter(prefix="/api", tags=["fs-sync"])


class OpenFolderRequest(BaseModel):
    resource_type: Literal[
        "course",
        "chapter",
        "chapter_html",
        "kb",
        "question",
        "data_root",
        "courses_root",
        "kb_root",
        "library_root",
        "questions_root",
        "notes_root",
        "private_root",
        "archives_root",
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


def _pick_folder_dialog_sync(prompt: str = "选择要链接到本地资料库的文件夹") -> str | None:
    """Open the native OS folder chooser and return the selected path, or None if cancelled."""
    system = platform.system()
    if system == "Darwin":
        safe_prompt = prompt.replace("\\", "\\\\").replace('"', '\\"')
        script = f'POSIX path of (choose folder with prompt "{safe_prompt}")'
        res = subprocess.run(
            ["osascript", "-e", script],
            capture_output=True,
            text=True,
            timeout=300,
        )
        if res.returncode != 0:
            return None
        chosen = res.stdout.strip()
        return chosen.rstrip("/") or chosen if chosen else None
    if system == "Windows":
        ps_cmd = (
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$f = New-Object System.Windows.Forms.FolderBrowserDialog; "
            "if ($f.ShowDialog() -eq 'OK') { $f.SelectedPath }"
        )
        res = subprocess.run(
            ["powershell", "-NoProfile", "-Command", ps_cmd],
            capture_output=True,
            text=True,
            timeout=300,
        )
        chosen = res.stdout.strip()
        return chosen or None
    # Linux fallback (zenity / kdialog)
    for cmd in (
        ["zenity", "--file-selection", "--directory", f"--title={prompt}"],
        ["kdialog", "--getexistingdirectory"],
    ):
        try:
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
            if res.returncode == 0 and res.stdout.strip():
                return res.stdout.strip()
            return None
        except FileNotFoundError:
            continue
    raise RuntimeError("当前系统未检测到可用的文件夹选择弹窗工具，请手动输入路径")


@router.post("/fs/pick-folder")
async def pick_local_folder() -> dict[str, object]:
    try:
        chosen = await asyncio.to_thread(_pick_folder_dialog_sync)
    except RuntimeError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    if not chosen:
        return {"cancelled": True, "path": ""}
    return {"cancelled": False, "path": chosen}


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

    if rtype == "data_root":
        target = cfg.data_dir
    elif rtype == "courses_root":
        target = cfg.courses_dir
    elif rtype == "kb_root":
        target = cfg.kb_dir
    elif rtype == "questions_root":
        target = cfg.questions_dir
    elif rtype == "library_root":
        target = cfg.library_dir
    elif rtype == "notes_root":
        target = cfg.notes_dir
    elif rtype == "private_root":
        target = cfg.private_dir
    elif rtype == "archives_root":
        target = cfg.archives_dir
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
        ch_id, ch_num = course_svc.html_owner(course, fname, ch_id)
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
    return await asyncio.to_thread(_refresh_courses, request)


def _refresh_courses(request: Request) -> dict[str, Any]:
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
            exists = conn.execute("SELECT slug FROM courses WHERE id = ?", (cid,)).fetchone()
            if exists and exists["slug"] != slug:
                # A copied course.json cannot take ownership of another existing folder.
                continue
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
                                "planned",
                                str(ch.get("updated_at") or now),
                            ),
                        )
                imported += 1
        if exists:
            try:
                if sync_course_file_to_db(db, meta_file):
                    updated += 1
            except (ValueError, TypeError, OSError):
                continue

        chapters_dir = sub / "chapters"
        if chapters_dir.is_dir():
            ch_files = list(sorted(chapters_dir.glob("*/chapter.json"))) + list(
                sorted(chapters_dir.glob("*.json"))
            )
            for ch_file in ch_files:
                try:
                    sync_chapter_file_to_db(db, ch_file, course_fs=course_fs)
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
    return await asyncio.to_thread(kb.refresh_from_disk)
