"""Course-scoped Idea annotations (document-anchored & chat excerpts)."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime
from typing import Any

from organon.db.connection import Database
from organon.services.course_service import CourseService
from organon.storage.course_fs import CourseFS


class IdeaService:
    def __init__(
        self, db: Database, course_fs: CourseFS, course_service: CourseService
    ) -> None:
        self.db = db
        self.course_fs = course_fs
        self.course_service = course_service

    def list_ideas(
        self, course_id: str, chapter_id: str | None = None
    ) -> list[dict[str, Any]]:
        with self.db.session() as conn:
            if chapter_id:
                rows = conn.execute(
                    """
                    SELECT * FROM idea_annotations
                    WHERE course_id = ? AND chapter_id = ?
                    ORDER BY created_at DESC
                    """,
                    (course_id, chapter_id),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT * FROM idea_annotations
                    WHERE course_id = ?
                    ORDER BY created_at DESC
                    """,
                    (course_id,),
                ).fetchall()
        return [self._row_to_idea(r) for r in rows]

    def list_all_ideas(
        self,
        *,
        course_id: str | None = None,
        source_type: str | None = None,
    ) -> list[dict[str, Any]]:
        """Aggregate anchored idea annotations across all projects."""
        clauses: list[str] = []
        params: list[Any] = []
        if course_id:
            clauses.append("ia.course_id = ?")
            params.append(course_id)
        if source_type:
            clauses.append("ia.source_type = ?")
            params.append(source_type)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"""
            SELECT ia.*,
                   COALESCE(c.title, '') AS course_title,
                   COALESCE(ch.title, '') AS chapter_title,
                   COALESCE(ch.chapter_number, 0) AS chapter_number
            FROM idea_annotations ia
            LEFT JOIN courses c ON c.id = ia.course_id
            LEFT JOIN chapters ch ON ch.id = ia.chapter_id
            {where}
            ORDER BY ia.updated_at DESC, ia.created_at DESC
        """
        with self.db.session() as conn:
            rows = conn.execute(sql, params).fetchall()
        result: list[dict[str, Any]] = []
        for r in rows:
            item = self._row_to_idea(r)
            item["course_title"] = str(r["course_title"] or "")
            item["chapter_title"] = str(r["chapter_title"] or "")
            item["chapter_number"] = int(r["chapter_number"] or 0)
            result.append(item)
        return result

    def create_idea(
        self,
        course_id: str,
        source_type: str,
        quote_text: str,
        content_md: str,
        chapter_id: str | None = None,
        block_id: str | None = None,
        anchor: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        idea_id = uuid.uuid4().hex[:12]
        now = datetime.now(UTC).isoformat()
        # Enforce SPEC rule: chat excerpts never store dialog anchor coordinates
        if source_type == "chat":
            anchor = None
            chapter_id = None
            block_id = None

        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO idea_annotations(
                    id, course_id, source_type, chapter_id, block_id,
                    anchor_json, quote_text, content_md, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    idea_id,
                    course_id,
                    source_type,
                    chapter_id,
                    block_id,
                    json.dumps(anchor, ensure_ascii=False) if anchor is not None else None,
                    quote_text,
                    content_md,
                    now,
                    now,
                ),
            )
        self._sync_disk(course_id)
        return self.get_idea(idea_id) or {}

    def get_idea(self, idea_id: str) -> dict[str, Any] | None:
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT * FROM idea_annotations WHERE id = ?", (idea_id,)
            ).fetchone()
        return self._row_to_idea(row) if row else None

    def update_idea(self, idea_id: str, content_md: str) -> dict[str, Any] | None:
        existing = self.get_idea(idea_id)
        if existing is None:
            return None
        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            conn.execute(
                "UPDATE idea_annotations SET content_md = ?, updated_at = ? WHERE id = ?",
                (content_md, now, idea_id),
            )
        self._sync_disk(existing["course_id"])
        return self.get_idea(idea_id)

    def delete_idea(self, idea_id: str) -> bool:
        existing = self.get_idea(idea_id)
        if existing is None:
            return False
        with self.db.session() as conn:
            conn.execute("DELETE FROM idea_annotations WHERE id = ?", (idea_id,))
        self._sync_disk(existing["course_id"])
        return True

    def _sync_disk(self, course_id: str) -> None:
        course = self.course_service.get_course(course_id)
        if course is None:
            return
        all_ideas = self.list_ideas(course_id)
        self.course_fs.write_ideas(course["slug"], all_ideas)

    @staticmethod
    def _row_to_idea(row: Any) -> dict[str, Any]:
        return {
            "id": row["id"],
            "course_id": row["course_id"],
            "source_type": row["source_type"],
            "chapter_id": row["chapter_id"],
            "block_id": row["block_id"],
            "anchor": json.loads(row["anchor_json"]) if row["anchor_json"] else None,
            "quote_text": row["quote_text"],
            "content_md": row["content_md"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }
