"""Course archiving to compressed .zip bundles and safe, verified one-click restore."""

from __future__ import annotations

import json
import re
import shutil
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from organon.db.connection import Database
from organon.services.course_service import ArchiveChangedError, CourseService
from organon.services.idea_service import IdeaService
from organon.services.question_service import QuestionService
from organon.storage.course_fs import CourseFS, ascii_question_folder, atomic_write_json, read_json
from organon.storage.watcher import sync_chapter_file_to_db, sync_course_file_to_db

MANIFEST_NAME = "archive_manifest.json"
_SAFE_ARCHIVE_RE = re.compile(r"^[A-Za-z0-9._-]+\.zip$")


class ArchiveConflictError(ValueError):
    """Raised when restoring an archive would overwrite an existing active course or question."""


def _check_zip(zf: zipfile.ZipFile) -> None:
    entries = zf.infolist()
    if len(entries) > 50000 or sum(e.file_size for e in entries) > 4 * 1024**3:
        raise ValueError("归档文件数量或解压总大小超限")
    for entry in entries:
        limit = 16 if entry.filename == MANIFEST_NAME else 512
        if entry.file_size > limit * 1024**2:
            raise ValueError("归档成员过大")
        path = Path(entry.filename)
        if path.is_absolute() or ".." in path.parts or "\\" in entry.filename:
            raise ValueError("归档成员路径无效")
        if (entry.external_attr >> 16) & 0o170000 == 0o120000:
            raise ValueError("归档不能包含符号链接")


def _extract(zf: zipfile.ZipFile, member: zipfile.ZipInfo, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    with zf.open(member) as src, dest.open("xb") as out:
        shutil.copyfileobj(src, out, 1024 * 1024)


def _is_same_or_subpath(child: Path, parent: Path) -> bool:
    try:
        child.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def _resolve_archive_path(archives_dir: Path, filename: str) -> Path:
    clean = filename.strip()
    if not clean or "/" in clean or "\\" in clean or not _SAFE_ARCHIVE_RE.match(clean):
        raise ValueError("非法的归档文件名")
    if (archives_dir / clean).is_symlink():
        raise ValueError("不支持归档链接")
    target = (archives_dir / clean).resolve()
    if target.parent != archives_dir.resolve():
        raise ValueError("归档文件路径越界")
    return target


def list_archived_courses(archives_dir: Path) -> list[dict[str, Any]]:
    archives_dir.mkdir(parents=True, exist_ok=True)
    items: list[dict[str, Any]] = []
    for zpath in sorted(archives_dir.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True):
        if zpath.is_symlink() or not zpath.is_file():
            continue
        manifest: dict[str, Any] = {}
        try:
            with zipfile.ZipFile(zpath, "r") as zf:
                _check_zip(zf)
                if MANIFEST_NAME in zf.namelist():
                    raw = zf.read(MANIFEST_NAME).decode("utf-8")
                    parsed = json.loads(raw)
                    if isinstance(parsed, dict):
                        manifest = parsed
        except (OSError, ValueError, zipfile.BadZipFile):
            manifest = {}
        stat = zpath.stat()
        try:
            ch_count = int(manifest.get("chapter_count") or 0)
        except (TypeError, ValueError):
            ch_count = 0
        try:
            q_count = int(manifest.get("question_count") or 0)
        except (TypeError, ValueError):
            q_count = 0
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
                "chapter_count": ch_count,
                "question_count": q_count,
                "archived_at": str(
                    manifest.get("archived_at")
                    or datetime.fromtimestamp(stat.st_mtime, tz=UTC).isoformat()
                ),
            }
        )
    return items


def _verify_questions(zf: zipfile.ZipFile, manifest: dict[str, Any]) -> set[str]:
    names = set(zf.namelist())
    ids = set()
    for name in names:
        if not re.fullmatch(r"questions/[^/]+/question[.]json", name):
            continue
        data = json.loads(zf.read(name))
        if not isinstance(data, dict) or data.get("course_id") != manifest.get("course_id"):
            raise ValueError("归档题目与课程不匹配")
        qid = data.get("id")
        if not isinstance(qid, str) or name != (
            f"questions/{ascii_question_folder(qid)}/question.json"
        ):
            raise ValueError("归档题目 ID 与目录不匹配")
        ids.add(qid)
        practice = (data.get("extra_meta") or {}).get("practice") or {}
        for image in practice.get("proof_images", []):
            filename = image.get("filename", "")
            path = f"questions/{ascii_question_folder(qid)}/proof_images/{filename}"
            if not filename or Path(filename).name != filename or path not in names:
                raise ValueError("归档缺少推导图片，已保留原数据")
    if len(ids) != int(manifest.get("question_count", len(ids))) or (
        "question_ids" in manifest and sorted(ids) != sorted(manifest["question_ids"])
    ):
        raise ValueError("归档题目与清单不一致")
    return ids


def archive_course_to_zip(
    course_id: str,
    *,
    archives_dir: Path,
    course_service: CourseService,
    question_service: QuestionService,
    idea_service: IdeaService,
    course_fs: CourseFS,
) -> dict[str, Any]:
    with course_service.db.session() as conn:
        version = course_service.archive_version(conn, course_id)
    course = course_service.get_course(course_id)
    if course is None:
        raise ValueError("课程不存在")

    slug = str(course["slug"])
    c_dir = course_fs.course_dir(slug)
    if c_dir.is_symlink() or c_dir.resolve().parent != course_fs.courses_dir.resolve():
        raise ValueError("课程目录无效")
    c_dir = c_dir.resolve()
    if not c_dir.is_dir():
        raise ValueError("课程本地目录不存在，无法归档")
    if not (c_dir / "course.json").is_file():
        raise ValueError("课程目录缺少 course.json，无法安全归档")

    resolved_archives = archives_dir.resolve()
    q_root = question_service.questions_dir.resolve()
    if _is_same_or_subpath(resolved_archives, c_dir) or _is_same_or_subpath(
        resolved_archives, q_root
    ):
        raise ValueError("归档目录不能位于课程或题库目录内部，请先在设置中更改归档路径")

    # Never flush over an unsynced external edit. Generate missing snapshots inside ZIP.
    questions = question_service.list_questions(course_id=course_id)
    ideas = idea_service.list_ideas(course_id)
    metadata = c_dir / "course.json"
    tracked = {c_dir: c_dir.stat(), metadata: metadata.stat()}
    disk_course = read_json(metadata)
    fields = ("id", "slug", "title", "brief", "overview_md", "outline_status",
              "tags", "difficulty", "settings", "mounted_category_ids")
    if not isinstance(disk_course, dict) or disk_course.get("id") != course_id or any(
        disk_course.get(k) != course.get(k) for k in fields if k in disk_course
    ):
        raise ValueError("课程信息有未同步的修改，请先刷新后再归档")
    outline = disk_course.get("chapters", [])
    chapters = course.get("chapters") or []
    fields = ("id", "chapter_number", "title", "summary_md")
    if not isinstance(outline, list) or len(outline) != len(chapters) or any(
        not isinstance(ch, dict) or not ch.get("id")
        or any(ch[k] != saved[k] for k in fields if k in ch)
        for ch, saved in zip(outline, chapters, strict=True)
    ):
        raise ValueError("章节规划有未同步的修改，请先刷新后再归档")
    snapshots = {}
    files = {}
    for q in questions:
        folder = ascii_question_folder(q["id"])
        qdir = q_root / folder
        if qdir.is_symlink():
            raise ValueError("题目目录不能是符号链接")
        if qdir.is_dir():
            tracked[qdir] = qdir.stat()
        disk = qdir / "question.json"
        flat = q_root / f"{folder}.json"
        if flat.exists() and disk.exists():
            raise ValueError("同一题目有多个磁盘版本，请先合并")
        source = flat if flat.exists() else disk
        snapshot = {k: v for k, v in q.items() if k not in {"local_path", "folder_exists"}}
        if source.exists():
            if source.is_symlink():
                raise ValueError("题目文件不能是符号链接")
            files[source] = source.stat()
            data = read_json(source)
            if not isinstance(data, dict) or data.get("id") != q["id"]:
                raise ValueError("题目文件无效，已中止归档")
            for key in ("course_id", "chapter_id", "blocks", "extra_meta", "question_type",
                        "knowledge_points", "difficulty", "title", "flagged", "status"):
                if key in data and data[key] != q[key]:
                    if source == flat and key == "title" and "blocks" not in data:
                        snapshot[key] = data[key]
                        continue
                    raise ValueError("题目有未同步的修改，请先刷新题库后再归档")
        snapshots[f"questions/{folder}/question.json"] = snapshot
        for fp in qdir.rglob("*"):
            if fp.is_symlink():
                raise ValueError("题目包含链接文件，已中止归档")
            if fp.is_dir():
                tracked[fp] = fp.stat()
            elif fp.is_file() and fp != disk:
                files[fp] = fp.stat()

    resolved_archives.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%d_%H%M%S_%f")
    safe_slug = re.sub(r"[^A-Za-z0-9._-]+", "_", slug).strip("_") or course_id
    zip_name = f"{safe_slug}_{stamp}.zip"
    zip_path = resolved_archives / zip_name
    tmp_path = resolved_archives / f".{zip_name}.tmp"

    block_ids = {}
    chapter_files = {}
    missing_chapters = {}
    for ch in chapters:
        cid = ch["id"]
        detail = question_service.chapter_service.get_chapter_detail(cid)
        if not detail or detail["status"] == "generating":
            raise ValueError("章节正在生成或已变更，请稍后归档")
        blocks = detail["blocks"]
        if not blocks:
            if ch["status"] == "ready":
                raise ValueError("已完成章节缺少正文，已中止归档")
            continue
        path = course_fs.find_chapter_file(slug, cid)
        if path is None:
            path = course_fs.chapter_dir(slug, ch["chapter_number"], cid) / "chapter.json"
            missing_chapters[cid] = detail
        chapter_files[cid] = "course/" + path.relative_to(c_dir).as_posix()
        block_ids[cid] = [blk["id"] for blk in blocks]
    manifest = {
        "course_id": course["id"],
        "slug": slug,
        "title": course["title"],
        "brief": course.get("brief") or "",
        "difficulty": course.get("difficulty") or "intermediate",
        "tags": course.get("tags") or [],
        "chapter_count": len(chapters),
        "idea_ids": sorted(i["id"] for i in ideas),
        "block_ids": block_ids,
        "chapter_ids": [str(ch["id"]) for ch in chapters],
        "question_count": len(questions),
        "question_ids": [str(q["id"]) for q in questions],
        "archived_at": datetime.now(UTC).isoformat(),
    }

    try:
        with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr(MANIFEST_NAME, json.dumps(manifest, ensure_ascii=False, indent=2))
            zf.writestr("course/course.json", json.dumps(course, ensure_ascii=False))
            if not (c_dir / "ideas" / "ideas.json").exists():
                zf.writestr("course/ideas/ideas.json", json.dumps(ideas, ensure_ascii=False))
            for cid, detail in missing_chapters.items():
                zf.writestr(chapter_files[cid], json.dumps(detail, ensure_ascii=False))
            for fp in sorted(c_dir.rglob("*")):
                if fp == c_dir / "course.json":
                    continue
                if fp.is_symlink():
                    raise ValueError("课程包含链接文件，已中止归档以保留原数据")
                tracked[fp] = fp.stat()
                if fp.is_file():
                    rel = fp.relative_to(c_dir).as_posix()
                    zf.write(fp, arcname=f"course/{rel}")
            for name, snapshot in snapshots.items():
                zf.writestr(name, json.dumps(snapshot, ensure_ascii=False))
            for fp in files:
                name = f"questions/{fp.relative_to(q_root).as_posix()}"
                if fp.parent != q_root and name not in snapshots:
                    zf.write(fp, arcname=name)

        # Verify ZIP integrity & required entries before deleting any active data
        with zipfile.ZipFile(tmp_path, "r") as zf:
            _check_zip(zf)
            names = set(zf.namelist())
            for cid, name in chapter_files.items():
                if name not in names:
                    raise ValueError("归档缺少章节文件")
                snapshot = json.loads(zf.read(name))
                detail = question_service.chapter_service.get_chapter_detail(cid)
                if not detail or not isinstance(snapshot, dict) or snapshot.get("id") != cid:
                    raise ValueError("章节快照无效，已保留原数据")
                if snapshot.get("status", "ready") != detail["status"]:
                    raise ValueError("章节状态尚未同步，已中止归档")
                if [
                    (blk["id"], blk["content"]) for blk in snapshot.get("blocks", [])
                ] != [(blk["id"], blk["content"]) for blk in detail["blocks"]]:
                    raise ValueError("章节与数据库不一致，请刷新后再归档")
            if json.loads(zf.read("course/ideas/ideas.json")) != ideas:
                raise ValueError("批注文件与数据库不一致，已中止归档以保留原数据")
            if zf.testzip() is not None:
                raise ValueError("归档压缩包校验失败，已保留原数据")
            if MANIFEST_NAME not in names or "course/course.json" not in names:
                raise ValueError("归档压缩包缺少必要课程元数据，已保留原数据")
            _verify_questions(zf, manifest)
        tracked.update(files)
        if zip_path.exists():
            raise ValueError("课程文件发生变化或归档已存在，请重试")
        tmp_path.replace(zip_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise

    # Only delete active course & question data after archive ZIP is verified on disk
    try:
        course_service.delete_course(course_id, expected_version=version, archived=tracked)
    except ArchiveChangedError:
        # The pre-delete conflict checks left the active course intact.
        zip_path.unlink(missing_ok=True)
        raise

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
        _check_zip(zf)
        names = set(zf.namelist())
        if MANIFEST_NAME not in names:
            raise ValueError("归档包缺少 archive_manifest.json，无法还原")
        if "course/course.json" not in names:
            raise ValueError("归档包缺少 course/course.json，无法还原")

        manifest = json.loads(zf.read(MANIFEST_NAME).decode("utf-8"))
        course_data = json.loads(zf.read("course/course.json").decode("utf-8"))
        if not isinstance(manifest, dict) or not isinstance(course_data, dict):
            raise ValueError("归档包元数据格式无效")

        slug = str(manifest.get("slug") or course_data.get("slug") or "").strip()
        restored_id = str(course_data.get("id") or manifest.get("course_id") or "").strip()
        title = str(course_data.get("title") or manifest.get("title") or slug)
        if not slug or "/" in slug or "\\" in slug or slug in {".", ".."}:
            raise ValueError("归档包中的课程目录名无效")
        if not restored_id or manifest.get("course_id", restored_id) != restored_id:
            raise ValueError("归档包课程 ID 缺失或不一致")

        courses_root = course_fs.courses_dir.resolve()
        target_course_dir = (courses_root / slug).resolve()
        if target_course_dir.parent != courses_root:
            raise ValueError("课程还原路径越界")

        # Strict conflict checks BEFORE mutating disk or database
        if course_service.get_course(restored_id) is not None:
            raise ArchiveConflictError(
                f"课程「{title}」（ID: {restored_id}）已存在于活跃工作区，拒绝覆盖"
            )
        with db.session() as conn:
            if conn.execute("SELECT 1 FROM courses WHERE slug = ?", (slug,)).fetchone():
                raise ArchiveConflictError(f"课程目录名「{slug}」已存在，拒绝覆盖")
            question_ids = _verify_questions(zf, manifest)
            manifest_qids = manifest.get("question_ids", sorted(question_ids))
            if manifest_qids:
                marks = ",".join("?" for _ in manifest_qids)
                if conn.execute(
                    f"SELECT 1 FROM question_units WHERE id IN ({marks}) LIMIT 1",
                    manifest_qids,
                ).fetchone():
                    raise ArchiveConflictError("归档包中的部分题目已存在于活跃题库，拒绝覆盖")

        if target_course_dir.exists() and any(target_course_dir.iterdir()):
            raise ArchiveConflictError(f"目标课程目录已存在且非空：{target_course_dir}")

        q_root = question_service.questions_dir.resolve()
        q_root.mkdir(parents=True, exist_ok=True)

        # Pre-check question folder collisions before extracting
        extracted_q_dirs: set[Path] = set()
        for member in zf.infolist():
            if member.is_dir():
                continue
            if member.filename.startswith("questions/"):
                rel = Path(member.filename[len("questions/") :])
                if rel.is_absolute() or ".." in rel.parts or not rel.parts:
                    continue
                q_top = (q_root / rel.parts[0]).resolve()
                if q_top.parent != q_root:
                    continue
                extracted_q_dirs.add(q_top)
        for q_top in extracted_q_dirs:
            if q_top.exists():
                raise ArchiveConflictError(f"目标题目目录已存在，拒绝覆盖：{q_top.name}")

        created_course_dir = not target_course_dir.exists()
        target_course_dir.mkdir(parents=True, exist_ok=True)
        written_q_dirs: list[Path] = []
        try:
            for member in zf.infolist():
                if member.is_dir():
                    continue
                name = member.filename
                if name.startswith("course/"):
                    rel = Path(name[len("course/") :])
                    if rel.is_absolute() or ".." in rel.parts:
                        continue
                    dest = (target_course_dir / rel).resolve()
                    if not dest.is_relative_to(target_course_dir):
                        continue
                    _extract(zf, member, dest)
                elif name.startswith("questions/"):
                    rel = Path(name[len("questions/") :])
                    if rel.is_absolute() or ".." in rel.parts or not rel.parts:
                        continue
                    dest = (q_root / rel).resolve()
                    if not dest.is_relative_to(q_root):
                        continue
                    q_top = (q_root / rel.parts[0]).resolve()
                    if q_top not in written_q_dirs:
                        written_q_dirs.append(q_top)
                    _extract(zf, member, dest)

            # Re-hydrate SQLite course, chapters, ideas, and questions
            now = datetime.now(UTC).isoformat()
            with db.session() as conn:
                conn.execute(
                    """
                    INSERT INTO courses(
                        id, slug, title, brief, overview_md, outline_status,
                        mounted_category_ids_json, tags_json, difficulty,
                        settings_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        restored_id,
                        slug,
                        title,
                        str(course_data.get("brief") or ""),
                        str(course_data.get("overview_md") or ""),
                        str(course_data.get("outline_status") or "draft"),
                        json.dumps(
                            course_data.get("mounted_category_ids") or [],
                            ensure_ascii=False,
                        ),
                        json.dumps(course_data.get("tags") or [], ensure_ascii=False),
                        str(course_data.get("difficulty") or "intermediate"),
                        json.dumps(course_data.get("settings") or {}, ensure_ascii=False),
                        str(course_data.get("created_at") or now),
                        now,
                    ),
                )

            course_json = target_course_dir / "course.json"
            if sync_course_file_to_db(db, course_json) != restored_id:
                raise ValueError("课程元数据还原失败")

            chapters_root = target_course_dir / "chapters"
            if chapters_root.is_dir():
                ch_files = sorted(
                    list(chapters_root.rglob("chapter.json")) + list(chapters_root.glob("*.json"))
                )
                seen_ch: set[Path] = set()
                for ch_file in ch_files:
                    r_ch = ch_file.resolve()
                    if r_ch in seen_ch or not ch_file.is_file():
                        continue
                    seen_ch.add(r_ch)
                    # Older interrupted archives kept the in-progress status on disk.
                    snapshot = read_json(ch_file)
                    if isinstance(snapshot, dict) and snapshot.get("status") == "generating":
                        atomic_write_json(ch_file, {**snapshot, "status": "planned"})
                    if sync_chapter_file_to_db(
                        db, ch_file, course_fs=course_fs, restoring=True
                    ) is None:
                        raise ValueError(f"章节还原失败：{ch_file.name}")

            restored = course_service.get_course(restored_id)
            actual_ids = {ch["id"] for ch in restored["chapters"]}
            if "chapter_ids" in manifest and actual_ids != set(manifest["chapter_ids"]):
                raise ValueError("章节还原不完整")
            ready = {
                ch["id"] for ch in course_data.get("chapters", []) if ch.get("status") == "ready"
            }
            if ready - {ch["id"] for ch in restored["chapters"] if ch["status"] == "ready"}:
                raise ValueError("归档缺少已完成章节的正文")
            for cid, expected in manifest.get("block_ids", {}).items():
                detail = question_service.chapter_service.get_chapter_detail(cid)
                if not detail or [blk["id"] for blk in detail["blocks"]] != expected:
                    raise ValueError("章节正文还原不完整")

            # Restore ideas.json into idea_annotations
            ideas_path = target_course_dir / "ideas" / "ideas.json"
            if ideas_path.is_file():
                raw_ideas = read_json(ideas_path)
                if not isinstance(raw_ideas, list) or any(
                    not isinstance(i, dict) or not i.get("id")
                    or not isinstance(i.get("content_md"), str) for i in raw_ideas
                ):
                    raise ValueError("归档批注缺少正文或 ID，已保留归档")
                if raw_ideas:
                    with db.session() as conn:
                        for item in raw_ideas:
                            conn.execute(
                                """
                                INSERT INTO idea_annotations(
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

            if "idea_ids" in manifest:
                with db.session() as conn:
                    ids = [r[0] for r in conn.execute(
                        "SELECT id FROM idea_annotations WHERE course_id=? ORDER BY id",
                        (restored_id,),
                    )]
                if ids != manifest["idea_ids"]:
                    raise ValueError("批注还原不完整，已保留归档")

            for qid in manifest_qids:
                path = question_service.question_dir(qid) / "question.json"
                question_service.sync_question_file(path)
            restored_ids = {q["id"] for q in question_service.list_questions(course_id=restored_id)}
            if restored_ids != set(manifest_qids):
                raise ValueError("题目还原不完整，已保留归档")
        except Exception:
            # Roll back partial DB rows & extracted directories; keep ZIP intact!
            with db.session() as conn:
                conn.execute("DELETE FROM question_units WHERE course_id = ?", (restored_id,))
                conn.execute("DELETE FROM courses WHERE id = ?", (restored_id,))
            if created_course_dir and target_course_dir.exists():
                shutil.rmtree(target_course_dir, ignore_errors=True)
            for q_top in written_q_dirs:
                if q_top.exists() and q_top.parent == q_root:
                    shutil.rmtree(q_top, ignore_errors=True)
            raise

    zip_path.unlink(missing_ok=True)
    restored = course_service.get_course(restored_id)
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
