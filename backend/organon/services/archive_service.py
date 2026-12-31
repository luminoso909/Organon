"""Course archiving to compressed .zip bundles and one-click restore."""

from __future__ import annotations

import json
import re
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from organon.db.connection import Database
from organon.services.course_service import CourseService
from organon.services.idea_service import IdeaService
from organon.services.question_service import QuestionService
from organon.storage.course_fs import CourseFS, read_json
from organon.storage.watcher import sync_chapter_file_to_db, sync_course_file_to_db

MANIFEST_NAME = "archive_manifest.json"
_SAFE_ARCHIVE_RE = re.compile(r"^[A-Za-z0-9._-]+\.zip$")


def _resolve_archive_path(archives_dir: Path, filename: str) -> Path:
    clean = filename.strip()
    if not clean or "/" in clean or "\\" in clean or not _SAFE_ARCHIVE_RE.match(clean):
        raise ValueError("非法的归档文件名")
    target = (archives_dir / clean).resolve()
    if target.parent != archives_dir.resolve():
        raise ValueError("归档文件路径越界")
    return target


def list_archived_courses(archives_dir: Path) -> list[dict[str, Any]]:
    archives_dir.mkdir(parents=True, exist_ok=True)
    items: list[dict[str, Any]] = []
    for zpath in sorted(archives_dir.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True):
        if not zpath.is_file():
            continue
        manifest: dict[str, Any] = {}
        try:
            with zipfile.ZipFile(zpath, "r") as zf:
                if MANIFEST_NAME in zf.namelist():
                    raw = zf.read(MANIFEST_NAME).decode("utf-8")
                    parsed = json.loads(raw)
                    if isinstance(parsed, dict):
                        manifest = parsed
        except (OSError, ValueError, zipfile.BadZipFile):
            manifest = {}
        stat = zpath.stat()
        items.append(
            {
                "filename": zpath.name,
                "size_bytes": stat.st_size,
                "course_id": str(manifest.get("course_id") or ""),
                "slug": str(manifest.get("slug") or zpath.stem),
                "title": str(manifest.get("title") or zpath.stem),
                "brief": str(manifest.get("brief") or ""),
                "difficulty": str(manifest.get("difficulty") or "intermediate"),
                "tags": manifest.get("tags") if isinstance(manifest.get("tags"), list) else [],
                "chapter_count": int(manifest.get("chapter_count") or 0),
                "question_count": int(manifest.get("question_count") or 0),
                "archived_at": str(
                    manifest.get("archived_at")
                    or datetime.fromtimestamp(stat.st_mtime, tz=UTC).isoformat()
                ),
            }
        )
    return items


def archive_course_to_zip(
    course_id: str,
    *,
    archives_dir: Path,
    course_service: CourseService,
    question_service: QuestionService,
    idea_service: IdeaService,
    course_fs: CourseFS,
) -> dict[str, Any]:
    course = course_service.get_course(course_id)
    if course is None:
        raise ValueError("课程不存在")

    slug = str(course["slug"])
    c_dir = course_fs.course_dir(slug)
    if not c_dir.is_dir():
        raise ValueError("课程本地目录不存在，无法归档")

    # Sync latest ideas to disk before packing
    idea_service._sync_disk(course_id)

    questions = question_service.list_questions(course_id=course_id)
    archives_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%d_%H%M%S")
    safe_slug = re.sub(r"[^A-Za-z0-9._-]+", "_", slug).strip("_") or course_id
    zip_name = f"{safe_slug}_{stamp}.zip"
    zip_path = archives_dir / zip_name
    tmp_path = archives_dir / f".{zip_name}.tmp"

    manifest = {
        "course_id": course["id"],
        "slug": slug,
        "title": course["title"],
        "brief": course.get("brief") or "",
        "difficulty": course.get("difficulty") or "intermediate",
        "tags": course.get("tags") or [],
        "chapter_count": len(course.get("chapters") or []),
        "question_count": len(questions),
        "archived_at": datetime.now(UTC).isoformat(),
    }

    try:
        with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr(MANIFEST_NAME, json.dumps(manifest, ensure_ascii=False, indent=2))
            for fp in sorted(c_dir.rglob("*")):
                if fp.is_file():
                    rel = fp.relative_to(c_dir).as_posix()
                    zf.write(fp, arcname=f"course/{rel}")
            for q in questions:
                q_folder = question_service.find_question_folder(q["id"])
                if q_folder is not None and q_folder.is_dir():
                    for fp in sorted(q_folder.rglob("*")):
                        if fp.is_file():
                            rel = fp.relative_to(q_folder).as_posix()
                            zf.write(fp, arcname=f"questions/{q_folder.name}/{rel}")
        tmp_path.replace(zip_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    # Remove active course & question folders after archive zip is safely written
    for q in questions:
        question_service.delete_question(q["id"])
    course_service.delete_course(course_id)

    return {
        "filename": zip_name,
        "path": str(zip_path),
        "size_bytes": zip_path.stat().st_size,
        **manifest,
    }


def restore_archived_course(
    filename: str,
    *,
    archives_dir: Path,
    db: Database,
    course_service: CourseService,
    question_service: QuestionService,
    course_fs: CourseFS,
) -> dict[str, Any]:
    zip_path = _resolve_archive_path(archives_dir, filename)
    if not zip_path.is_file():
        raise FileNotFoundError("归档文件不存在")

    with zipfile.ZipFile(zip_path, "r") as zf:
        if MANIFEST_NAME not in zf.namelist():
            raise ValueError("归档包缺少 archive_manifest.json，无法还原")
        manifest = json.loads(zf.read(MANIFEST_NAME).decode("utf-8"))
        slug = str(manifest.get("slug") or "").strip()
        course_id = str(manifest.get("course_id") or "").strip()
        if not slug or "/" in slug or "\\" in slug or slug in {".", ".."}:
            raise ValueError("归档包中的课程目录名无效")

        target_course_dir = (course_fs.courses_dir / slug).resolve()
        if target_course_dir.parent != course_fs.courses_dir.resolve():
            raise ValueError("课程还原路径越界")
        target_course_dir.mkdir(parents=True, exist_ok=True)
        q_root = question_service.questions_dir.resolve()
        q_root.mkdir(parents=True, exist_ok=True)

        for member in zf.infolist():
            if member.is_dir():
                continue
            name = member.filename
            if name.startswith("course/"):
                rel = Path(name[len("course/") :])
                if rel.is_absolute() or ".." in rel.parts:
                    continue
                dest = (target_course_dir / rel).resolve()
                if not str(dest).startswith(str(target_course_dir)):
                    continue
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(zf.read(member))
            elif name.startswith("questions/"):
                rel = Path(name[len("questions/") :])
                if rel.is_absolute() or ".." in rel.parts:
                    continue
                dest = (q_root / rel).resolve()
                if not str(dest).startswith(str(q_root)):
                    continue
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(zf.read(member))

    # Re-hydrate SQLite course, chapters, questions, and ideas
    course_json = target_course_dir / "course.json"
    if not course_json.is_file():
        raise ValueError("归档包中缺少 course.json")
    course_data = read_json(course_json)
    if not isinstance(course_data, dict):
        raise ValueError("归档包中的 course.json 格式无效")
    restored_id = str(course_data.get("id") or course_id).strip()
    if not restored_id:
        raise ValueError("归档包中缺少课程 ID")
    now = datetime.now(UTC).isoformat()
    with db.session() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO courses(
                id, slug, title, brief, overview_md, outline_status,
                mounted_category_ids_json, tags_json, difficulty,
                settings_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                restored_id,
                slug,
                str(course_data.get("title") or manifest.get("title") or slug),
                str(course_data.get("brief") or ""),
                str(course_data.get("overview_md") or ""),
                str(course_data.get("outline_status") or "draft"),
                json.dumps(course_data.get("mounted_category_ids") or [], ensure_ascii=False),
                json.dumps(course_data.get("tags") or [], ensure_ascii=False),
                str(course_data.get("difficulty") or "intermediate"),
                json.dumps(course_data.get("settings") or {}, ensure_ascii=False),
                str(course_data.get("created_at") or now),
                now,
            ),
        )
    sync_course_file_to_db(db, course_json)
    chapters_root = target_course_dir / "chapters"
    if chapters_root.is_dir():
        for ch_file in sorted(chapters_root.rglob("chapter.json")):
            sync_chapter_file_to_db(db, ch_file)

    # Restore ideas.json into idea_annotations
    ideas_path = target_course_dir / "ideas" / "ideas.json"
    if ideas_path.is_file() and restored_id:
        try:
            raw_ideas = read_json(ideas_path)
            if isinstance(raw_ideas, list):
                now = datetime.now(UTC).isoformat()
                with db.session() as conn:
                    for item in raw_ideas:
                        if not isinstance(item, dict) or not item.get("id"):
                            continue
                        conn.execute(
                            """
                            INSERT OR REPLACE INTO idea_annotations(
                                id, course_id, source_type, chapter_id, block_id,
                                anchor_json, quote_text, content_md, created_at, updated_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            """,
                            (
                                str(item["id"]),
                                restored_id,
                                str(item.get("source_type") or "document"),
                                item.get("chapter_id"),
                                item.get("block_id"),
                                json.dumps(item["anchor"], ensure_ascii=False)
                                if item.get("anchor") is not None
                                else None,
                                str(item.get("quote_text") or ""),
                                str(item.get("content_md") or ""),
                                str(item.get("created_at") or now),
                                str(item.get("updated_at") or now),
                            ),
                        )
        except (OSError, ValueError):
            pass

    question_service.refresh_from_disk(prune_missing=False)
    zip_path.unlink(missing_ok=True)
    restored = course_service.get_course(restored_id) if restored_id else None
    return {
        "restored": True,
        "course": restored,
        "filename": filename,
    }


def delete_archived_course(filename: str, *, archives_dir: Path) -> bool:
    zip_path = _resolve_archive_path(archives_dir, filename)
    if not zip_path.is_file():
        return False
    zip_path.unlink(missing_ok=True)
    return True
