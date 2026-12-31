"""Watch courses/ and questions/ for external CLI edits, sync into SQLite & broadcast UI refresh."""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from watchfiles import awatch

from organon.db.connection import Database
from organon.services.chapter_service import sanitize_block_content
from organon.storage.course_fs import CourseFS, read_json
from organon.ws.events import EventBus

logger = logging.getLogger(__name__)


def sync_chapter_file_to_db(
    db: Database, chapter_path: Path, course_fs: CourseFS | None = None,
    *, expected_id: str | None = None, restoring: bool = False,
) -> str | None:
    """Sync an edited chapter JSON file back into SQLite chapter_blocks & chapter HTML."""
    data = read_json(chapter_path)
    if not isinstance(data, dict) or "id" not in data or "blocks" not in data:
        return None
    chapter_id = data["id"]
    if not isinstance(chapter_id, str) or not chapter_id:
        return None
    if expected_id and chapter_id != expected_id:
        return None
    if data.get("status", "ready") not in ("ready", "planned"):
        return None
    if not isinstance(data.get("title", ""), str):
        return None
    blocks_data = data["blocks"]
    draft = restoring and data.get("status") == "planned"
    if not isinstance(blocks_data, list) or (not draft and not blocks_data):
        return None
    seen = set()
    for blk in blocks_data:
        if not isinstance(blk, dict):
            return None
        bid = blk.get("id")
        if (
            not isinstance(bid, str) or not bid.strip() or bid in seen
            or blk.get("chapter_id", chapter_id) != chapter_id
            or blk.get("block_type") not in ("markdown", "code", "interactive")
            or not isinstance(blk.get("content"), str) or (not draft and not blk["content"].strip())
            or not isinstance(blk.get("meta", {}), dict)
        ):
            return None
        seen.add(bid)
    now = datetime.now(UTC).isoformat()

    with db.session() as conn:
        conn.execute("BEGIN IMMEDIATE")
        ch_row = conn.execute(
            """
            SELECT ch.id, ch.course_id, ch.chapter_number, ch.status, c.slug AS course_slug
            FROM chapters ch
            JOIN courses c ON c.id = ch.course_id
            WHERE ch.id = ?
            """,
            (chapter_id,),
        ).fetchone()
        if ch_row is None or ch_row["status"] == "generating":
            return None
        if data.get("course_id", ch_row["course_id"]) != ch_row["course_id"] or any(
            block.get("course_id", ch_row["course_id"]) != ch_row["course_id"]
            for block in blocks_data
        ):
            return None
        fs = course_fs or CourseFS(db.db_path.parent / "courses")
        root = fs.courses_dir.resolve()
        expected = root / ch_row["course_slug"] / "chapters"
        path = chapter_path.resolve()
        nested = fs.chapter_dir_name(ch_row["chapter_number"], chapter_id)
        if not path.is_relative_to(root) or not (
            (path.parent == expected and path.suffix == ".json")
            or path == expected / nested / "chapter.json"
        ):
            return None
        if conn.execute(
            "SELECT 1 FROM chapter_blocks WHERE chapter_id != ? AND id IN "
            "(SELECT value FROM json_each(?)) LIMIT 1",
            (chapter_id, json.dumps(list(seen))),
        ).fetchone():
            return None
        title = str(data.get("title", "")).strip()
        next_status = "planned" if data.get("status") == "planned" else "ready"
        quiz_preset = data.get("quiz_preset")

        if title:
            conn.execute(
                "UPDATE chapters SET title = ?, status = ?, updated_at = ? WHERE id = ?",
                (title, next_status, now, chapter_id),
            )
        else:
            conn.execute(
                "UPDATE chapters SET status = ?, updated_at = ? WHERE id = ?",
                (next_status, now, chapter_id),
            )
        if isinstance(quiz_preset, dict) and quiz_preset:
            conn.execute(
                "UPDATE chapters SET quiz_preset_json = ? WHERE id = ?",
                (json.dumps(quiz_preset, ensure_ascii=False), chapter_id),
            )

        conn.execute("DELETE FROM chapter_blocks WHERE chapter_id = ?", (chapter_id,))
        for idx, blk in enumerate(blocks_data):
            blk_id = blk["id"]
            btype = blk["block_type"]
            meta = dict(blk.get("meta", {}))
            short_title = str(
                blk.get("short_title")
                or meta.get("short_title")
                or meta.get("title")
                or f"内容块 {idx + 1}"
            ).strip()
            summary = str(blk.get("summary") or meta.get("summary") or "").strip()
            meta["title"] = short_title
            meta["short_title"] = short_title
            meta["summary"] = summary
            content = sanitize_block_content(btype, str(blk.get("content", "")), title=short_title)

            if btype == "interactive":
                fname = str(
                    meta.get("html_filename")
                    or f"ch{int(ch_row['chapter_number']):02d}_{blk_id}.html"
                )
                meta["html_filename"] = fname
                if course_fs is not None and content.strip():
                    course_fs.write_chapter_html(
                        str(ch_row["course_slug"]),
                        int(ch_row["chapter_number"]),
                        chapter_id,
                        fname,
                        content,
                    )

            conn.execute(
                """
                INSERT INTO chapter_blocks(
                    id, chapter_id, ord, block_type, content, meta_json, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    blk_id,
                    chapter_id,
                    idx,
                    btype,
                    content,
                    json.dumps(meta, ensure_ascii=False),
                    now,
                ),
            )
    return chapter_id


def sync_course_file_to_db(db: Database, course_path: Path) -> str | None:
    """Sync CLI-edited course.json (overview_md & planned chapters) back into SQLite."""
    data = read_json(course_path)
    if not isinstance(data, dict) or not data.get("id"):
        return None
    course_id = str(data["id"])
    now = datetime.now(UTC).isoformat()

    with db.session() as conn:
        row = conn.execute("SELECT * FROM courses WHERE id = ?", (course_id,)).fetchone()
        if row is None or course_path.resolve().parent.name != row["slug"]:
            return None
        for key in ("mounted_category_ids", "tags"):
            if key in data and (not isinstance(data[key], list) or not all(
                isinstance(v, str) for v in data[key]
            )):
                return None
        if not isinstance(data.get("settings", {}), dict):
            return None
        conn.execute(
            """UPDATE courses SET title=?, brief=?, overview_md=?, outline_status=?,
                mounted_category_ids_json=?, tags_json=?, difficulty=?, settings_json=?,
                updated_at=? WHERE id=?""",
            (
                str(data.get("title") or row["title"]), str(data.get("brief", row["brief"])),
                str(data.get("overview_md", row["overview_md"])),
                str(data.get("outline_status", row["outline_status"])),
                json.dumps(data["mounted_category_ids"]) if "mounted_category_ids" in data
                else row["mounted_category_ids_json"],
                json.dumps(data["tags"], ensure_ascii=False)
                if "tags" in data else row["tags_json"],
                str(data.get("difficulty", row["difficulty"])),
                json.dumps(data["settings"], ensure_ascii=False) if "settings" in data
                else row["settings_json"],
                now, course_id,
            ),
        )
        chapters = data.get("chapters")
        if isinstance(chapters, list) and chapters:
            for idx, ch in enumerate(chapters, start=1):
                if not isinstance(ch, dict):
                    continue
                ch_id = str(ch.get("id") or f"ch_{course_id[:6]}_{idx:02d}")
                ch_num = int(ch.get("chapter_number", idx))
                ch_title = str(ch.get("title") or f"第 {ch_num} 章").strip()
                ch_sum = str(ch.get("summary_md", "")).strip()
                ch_status = "planned"
                existing_ch = conn.execute(
                    "SELECT id FROM chapters WHERE id = ?", (ch_id,)
                ).fetchone()
                if existing_ch is None:
                    conn.execute(
                        """
                        INSERT INTO chapters(
                            id, course_id, chapter_number, title, summary_md, status, updated_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """,
                        (ch_id, course_id, ch_num, ch_title, ch_sum, ch_status, now),
                    )
                else:
                    conn.execute(
                        """
                        UPDATE chapters
                        SET chapter_number = ?, title = ?, summary_md = ?, updated_at = ?
                        WHERE id = ? AND course_id = ?
                        """,
                        (ch_num, ch_title, ch_sum, now, ch_id, course_id),
                    )
    return course_id


async def run_course_watcher(
    courses_dir: Path,
    db: Database,
    event_bus: EventBus,
    stop_event: asyncio.Event,
    course_fs: CourseFS | None = None,
) -> None:
    """Background task watching data/courses/ for CLI file modifications."""
    courses_dir.mkdir(parents=True, exist_ok=True)
    try:
        async for changes in awatch(courses_dir, stop_event=stop_event, debounce=220):
            notified_courses: set[str] = set()
            for _change, raw_path in changes:
                path = Path(raw_path)
                if path.name.startswith(".") or path.suffix == ".tmp":
                    continue
                try:
                    rel = path.relative_to(courses_dir)
                except ValueError:
                    continue
                parts = rel.parts
                if len(parts) < 2 or ".organon_tasks" in parts:
                    continue
                slug = parts[0]

                with db.session() as conn:
                    c_row = conn.execute(
                        "SELECT id FROM courses WHERE slug = ?", (slug,)
                    ).fetchone()
                if c_row is None:
                    continue
                course_id = str(c_row["id"])

                if len(parts) >= 3 and parts[1] == "chapters" and path.suffix == ".json":
                    try:
                        chapter_id = sync_chapter_file_to_db(db, path, course_fs=course_fs)
                        if chapter_id:
                            await event_bus.broadcast(
                                "chapter_updated",
                                {"course_id": course_id, "chapter_id": chapter_id},
                            )
                            notified_courses.add(course_id)
                    except Exception as exc:
                        logger.debug("Skipping partial chapter JSON %s: %s", path, exc)
                elif (
                    len(parts) >= 3
                    and (parts[1] == "html" or (parts[1] == "chapters" and "html" in parts))
                    and path.suffix == ".html"
                ):
                    await event_bus.broadcast(
                        "html_updated",
                        {"course_id": course_id, "filename": path.name},
                    )
                    notified_courses.add(course_id)
                elif parts[1] == "course.json":
                    try:
                        sync_course_file_to_db(db, path)
                    except Exception as exc:
                        logger.debug("Skipping partial course JSON %s: %s", path, exc)
                    notified_courses.add(course_id)

            for cid in notified_courses:
                await event_bus.broadcast("course_updated", {"course_id": cid})
    except asyncio.CancelledError:
        return
    except Exception as exc:
        logger.warning("Course watcher stopped unexpectedly: %s", exc)


async def run_questions_watcher(
    question_service: Any,
    event_bus: EventBus,
    stop_event: asyncio.Event,
) -> None:
    """Background task watching questions_dir for CLI-authored question units."""
    q_dir: Path = question_service.questions_dir
    q_dir.mkdir(parents=True, exist_ok=True)
    try:
        async for changes in awatch(q_dir, stop_event=stop_event, debounce=300):
            changed = False
            for path in {Path(p) for _, p in changes}:
                if path.name != "question.json" and not path.match("q_*.json"):
                    continue
                try:
                    # Local saves already match SQLite but other tabs still need notification.
                    changed = True
                    result = await asyncio.to_thread(question_service.sync_question_file, path)
                    if result:
                        created, chapter_id = result
                        if created and chapter_id:
                            await asyncio.to_thread(
                                question_service.compact_chapter_rounds, chapter_id
                            )
                except Exception as exc:
                    logger.debug("Skipping partial question %s: %s", path, exc)
            if changed:
                await event_bus.broadcast("questions_updated", {})
    except asyncio.CancelledError:
        return
    except Exception as exc:
        logger.warning("Questions watcher stopped unexpectedly: %s", exc)


class WatcherManager:
    """Manages course & question directory watchers and hot-restarts when paths change."""

    def __init__(
        self,
        db: Database,
        course_fs: CourseFS,
        question_service: Any,
        event_bus: EventBus,
        enabled: bool = True,
    ) -> None:
        self.db = db
        self.course_fs = course_fs
        self.question_service = question_service
        self.event_bus = event_bus
        self.enabled = enabled
        self._stop_event: asyncio.Event | None = None
        self._tasks: list[asyncio.Task[None]] = []
        self.watched_courses_dir: Path | None = None
        self.watched_questions_dir: Path | None = None

    async def _supervise(self, watch: Any, *args: Any) -> None:
        stop = self._stop_event
        while stop and not stop.is_set():
            try:
                await watch(*args)
            except Exception:
                logger.exception("Watcher failed, retrying")
            if not stop.is_set():
                await asyncio.sleep(1)

    def start(self) -> None:
        self.watched_courses_dir = self.course_fs.courses_dir.resolve()
        self.watched_questions_dir = self.question_service.questions_dir.resolve()
        if not self.enabled:
            return
        self._stop_event = asyncio.Event()
        self._tasks = [
            asyncio.create_task(
                self._supervise(
                    run_course_watcher, self.watched_courses_dir,
                    self.db,
                    self.event_bus,
                    self._stop_event,
                    self.course_fs,
                )
            ),
            asyncio.create_task(
                self._supervise(
                    run_questions_watcher, self.question_service,
                    self.event_bus,
                    self._stop_event,
                )
            ),
        ]

    async def stop(self) -> None:
        if self._stop_event is not None:
            self._stop_event.set()
        for task in self._tasks:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
        self._tasks = []
        self._stop_event = None

    async def restart_if_paths_changed(self) -> bool:
        next_courses = self.course_fs.courses_dir.resolve()
        next_questions = self.question_service.questions_dir.resolve()
        if (
            self.watched_courses_dir == next_courses
            and self.watched_questions_dir == next_questions
            and (not self.enabled or (len(self._tasks) == 2 and all(
                not task.done() for task in self._tasks
            )))
        ):
            return False
        await self.stop()
        self.start()
        logger.info(
            "Hot-reloaded file watchers: courses=%s questions=%s",
            self.watched_courses_dir,
            self.watched_questions_dir,
        )
        return True
