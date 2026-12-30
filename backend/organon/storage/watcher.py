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
    db: Database, chapter_path: Path, course_fs: CourseFS | None = None
) -> str | None:
    """Sync an edited chapter JSON file back into SQLite chapter_blocks & chapter HTML."""
    data = read_json(chapter_path)
    if not isinstance(data, dict) or "id" not in data or "blocks" not in data:
        return None
    chapter_id = str(data["id"])
    now = datetime.now(UTC).isoformat()

    with db.session() as conn:
        ch_row = conn.execute(
            """
            SELECT ch.id, ch.course_id, ch.chapter_number, c.slug AS course_slug
            FROM chapters ch
            JOIN courses c ON c.id = ch.course_id
            WHERE ch.id = ?
            """,
            (chapter_id,),
        ).fetchone()
        if ch_row is None:
            return None
        title = str(data.get("title", "")).strip()
        blocks_data = data.get("blocks", [])
        next_status = "ready" if blocks_data else str(data.get("status") or "planned")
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
            if not isinstance(blk, dict):
                continue
            blk_id = str(blk.get("id") or f"{chapter_id}_b{idx}")
            btype = str(blk.get("block_type", "markdown"))
            if btype not in {"markdown", "code", "interactive"}:
                btype = "markdown"
            meta = dict(blk.get("meta")) if isinstance(blk.get("meta"), dict) else {}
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
        exists = conn.execute("SELECT id FROM courses WHERE id = ?", (course_id,)).fetchone()
        if exists is None:
            return None
        overview_md = str(data.get("overview_md", ""))
        outline_status = str(data.get("outline_status", "draft"))
        conn.execute(
            "UPDATE courses SET overview_md = ?, outline_status = ?, updated_at = ? WHERE id = ?",
            (overview_md, outline_status, now, course_id),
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
                ch_status = str(ch.get("status", "planned"))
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
                        WHERE id = ?
                        """,
                        (ch_num, ch_title, ch_sum, now, ch_id),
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
            relevant = any(
                Path(p).suffix == ".json" and not Path(p).name.startswith(".")
                for _, p in changes
            )
            if not relevant:
                continue
            try:
                question_service.refresh_from_disk()
                await event_bus.broadcast("questions_updated", {})
            except Exception as exc:
                logger.debug("Questions watcher refresh skipped: %s", exc)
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

    def start(self) -> None:
        self.watched_courses_dir = self.course_fs.courses_dir.resolve()
        self.watched_questions_dir = self.question_service.questions_dir.resolve()
        if not self.enabled:
            return
        self._stop_event = asyncio.Event()
        self._tasks = [
            asyncio.create_task(
                run_course_watcher(
                    self.watched_courses_dir,
                    self.db,
                    self.event_bus,
                    self._stop_event,
                    course_fs=self.course_fs,
                )
            ),
            asyncio.create_task(
                run_questions_watcher(
                    self.question_service,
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
