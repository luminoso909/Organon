"""Practice question generation, precision review, multi-round compaction & CRUD service."""

from __future__ import annotations

import asyncio
import base64
import json
import mimetypes
import re
import shutil
import sqlite3
import threading
import uuid
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image

from organon.db.connection import Database
from organon.kb.retriever import KBService
from organon.models.settings import AppSettings
from organon.providers.llm import (
    BaseLLMProvider,
    LLMMessage,
    extract_json_payload,
    resolve_llm_provider,
)
from organon.services.chapter_service import (
    ChapterService,
    sanitize_html_content,
    sanitize_markdown_content,
)
from organon.services.course_service import CourseService
from organon.storage.course_fs import (
    CourseFS,
    ascii_question_folder,
    atomic_write_json,
    atomic_write_text,
    read_json,
)

QUESTION_TYPES: tuple[str, ...] = (
    "choice",
    "calculation",
    "short_answer",
    "essay",
    "interactive",
    "code",
    "proof",
    "feynman",
    "synthesis",
)

LEGACY_QUESTION_TYPE_MAP: dict[str, str] = {
    "problem": "calculation",
    "creative": "synthesis",
}


def normalize_question_type(raw: str | None, default: str = "calculation") -> str:
    s = str(raw or "").strip().lower()
    s = LEGACY_QUESTION_TYPE_MAP.get(s, s)
    return s if s in QUESTION_TYPES else default


QUESTION_TYPE_LABELS: dict[str, str] = {
    "choice": "选择题（纯客观 A/B/C/D 选项，每项干扰项对应典型误解，不可混入简答/填空）",
    "calculation": "计算题（求解具体数值/闭式解/矩阵/积分/复杂度等，2~4 递进小问，不含证明）",
    "short_answer": "简答题（名词解释、唯一答案填空骨架或条目要点列举）",
    "essay": "论述题（含案例分析，多视角对比、体系融通、立场与反驳，给参考思路与评分维度）",
    "interactive": "交互题（以自包含 HTML5 交互组件为主体，设问必须围绕操作组件才能获得的信息）",
    "code": "代码题（写代码实现、读代码预测输出/找 bug/复杂度分析，或已有代码改错）",
    "proof": "推导题（严格论证命题或推导结论，条件与量词完整，答案分步给推理链与引理）",
    "feynman": "费曼反问（讲解型，要求用户用自己的话讲给外行听，标准答案给评分维度与讲解骨架）",
    "synthesis": "综合题（跨章节/跨学科开放构造、迁移应用、逆向出题或多方法对比）",
}

QUESTION_TYPE_ZH: dict[str, str] = {
    "choice": "选择",
    "calculation": "计算",
    "short_answer": "简答",
    "essay": "论述",
    "interactive": "交互",
    "code": "代码",
    "proof": "推导",
    "feynman": "费曼反问",
    "synthesis": "综合",
    "problem": "计算",
    "creative": "综合",
}

DIFFICULTY_TIERS: tuple[str, ...] = ("easy", "medium", "hard", "expert")
DIFFICULTY_ORDER: dict[str, int] = {"easy": 0, "medium": 1, "hard": 2, "expert": 3}

# Exact tier mixing specifications requested by user:
# - easy:   100% easy
# - medium: 40% easy, 60% medium
# - hard:   20% easy, 40% medium, 40% hard
# - expert: 30% medium, 40% hard, 30% expert
TIER_MIX_WEIGHTS: dict[str, list[tuple[str, float]]] = {
    "easy": [("easy", 1.0)],
    "medium": [("easy", 0.4), ("medium", 0.6)],
    "hard": [("easy", 0.2), ("medium", 0.4), ("hard", 0.4)],
    "expert": [("medium", 0.3), ("hard", 0.4), ("expert", 0.3)],
}


def compute_difficulty_plan(tier: str, count: int) -> list[str]:
    """Apportion `count` questions across difficulties matching the exact 4-tier ratios."""
    norm_tier = tier.strip().lower()
    if norm_tier not in TIER_MIX_WEIGHTS:
        norm_tier = "medium"
    n = max(1, min(int(count), 40))
    if n == 1:
        return [norm_tier]

    weights = TIER_MIX_WEIGHTS[norm_tier]
    exact = [(lvl, n * w) for lvl, w in weights]
    floors = {lvl: int(val) for lvl, val in exact}
    remainder = n - sum(floors.values())

    # Hamilton / Largest Remainder apportionment; ties favor higher difficulty
    ranked = sorted(
        exact,
        key=lambda kv: (kv[1] - int(kv[1]), DIFFICULTY_ORDER[kv[0]]),
        reverse=True,
    )
    for idx in range(remainder):
        lvl = ranked[idx % len(ranked)][0]
        floors[lvl] += 1

    plan: list[str] = []
    for lvl, _ in sorted(weights, key=lambda kv: DIFFICULTY_ORDER[kv[0]]):
        plan.extend([lvl] * floors[lvl])
    return plan


def compute_type_plan(question_types: list[str] | None, count: int) -> list[str]:
    """Distribute selected question types evenly across all `count` slots."""
    valid: list[str] = []
    for t in question_types or []:
        cleaned = LEGACY_QUESTION_TYPE_MAP.get(str(t).strip().lower(), str(t).strip().lower())
        if cleaned in QUESTION_TYPES and cleaned not in valid:
            valid.append(cleaned)
    if not valid:
        valid = ["choice", "calculation", "short_answer"]
    n = max(1, min(int(count), 40))
    return [valid[i % len(valid)] for i in range(n)]


def normalize_quiz_preset(
    raw: dict[str, Any] | None,
    course_difficulty: str = "intermediate",
    blocks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Produce a valid pre-filled chapter quiz preset (direction is always blank in UI)."""
    default_tier = {
        "beginner": "easy",
        "intermediate": "medium",
        "research": "hard",
    }.get(course_difficulty, "medium")

    has_interactive = any(b.get("block_type") == "interactive" for b in (blocks or []))
    default_types = (
        ["choice", "calculation", "short_answer", "interactive"]
        if has_interactive
        else ["choice", "calculation", "short_answer", "proof"]
    )

    if not isinstance(raw, dict) or not raw:
        return {
            "difficulty": default_tier,
            "count": 10,
            "question_types": default_types,
            "rationale": "已根据课程难度与本章块结构预选默认题型与数量。",
        }

    diff = str(raw.get("difficulty", default_tier)).strip().lower()
    if diff not in DIFFICULTY_TIERS:
        diff = default_tier

    try:
        cnt = max(1, min(int(raw.get("count", 10)), 30))
    except (TypeError, ValueError):
        cnt = 10

    raw_types = raw.get("question_types")
    q_types: list[str] = []
    if isinstance(raw_types, list):
        for item in raw_types:
            s = LEGACY_QUESTION_TYPE_MAP.get(str(item).strip().lower(), str(item).strip().lower())
            if s in QUESTION_TYPES and s not in q_types:
                q_types.append(s)
    if not q_types:
        q_types = default_types

    rationale = str(raw.get("rationale") or "").strip() or (
        "已根据本章知识点结构与难度自动推荐题型组合。"
    )
    return {
        "difficulty": diff,
        "count": cnt,
        "question_types": q_types,
        "rationale": rationale,
    }


def _clean_choice_option_text(raw: str) -> str:
    """Clean stray bold markers (e.g. '** ' leaked from '**A.**') from option text."""
    txt = re.sub(r"\s+", " ", str(raw or "")).strip()
    # Strip stray leading '**' left over from '**A.** text' when count of '**' is odd
    if txt.startswith("**") and txt.count("**") % 2 == 1:
        txt = txt[2:].lstrip()
    if txt.endswith("**") and txt.count("**") % 2 == 1:
        txt = txt[:-2].rstrip()
    # Remove accidental space right after opening '**' at start of option
    txt = re.sub(r"^\*\*\s+", "**", txt)
    return txt.strip()


def extract_choice_data(
    stem_md: str,
    answer_md: str,
    raw_options: Any = None,
    raw_correct: Any = None,
) -> dict[str, Any]:
    """Extract single- or multi-subquestion A/B/C/D options and correct keys."""
    groups: list[list[dict[str, str]]] = []

    if stem_md:
        matches = re.findall(
            r"(?:^|\n)\s*(?:[-*]\s*)?(?:\*\*)?([A-D])(?:\*\*)?\s*[.．、:：)\]]\s*(?:\*\*)?\s*(.+?)(?=\n\s*(?:[-*]\s*)?(?:\*\*)?[A-D](?:\*\*)?\s*[.．、:：)\]]|\n\s*\n|$)",
            stem_md,
            flags=re.DOTALL,
        )
        cur: list[dict[str, str]] = []
        for k, txt in matches:
            k_up = k.strip().upper()
            cleaned = _clean_choice_option_text(txt)
            if k_up not in {"A", "B", "C", "D"} or not cleaned:
                continue
            if cur and (k_up == "A" or any(o["key"] == k_up for o in cur)):
                if len(cur) >= 2:
                    groups.append(cur)
                cur = []
            cur.append({"key": k_up, "text": cleaned})
        if len(cur) >= 2:
            groups.append(cur)

    if not groups and isinstance(raw_options, list):
        single: list[dict[str, str]] = []
        for item in raw_options:
            if isinstance(item, dict):
                k = str(item.get("key") or "").strip().upper()[:1]
                txt = _clean_choice_option_text(str(item.get("text") or ""))
                if k in {"A", "B", "C", "D"} and txt and not any(o["key"] == k for o in single):
                    single.append({"key": k, "text": txt})
        if len(single) >= 2:
            groups.append(single)

    # Extract per-subquestion correct option lists from answer_md / raw_correct
    correct_lists: list[list[str]] = []
    if answer_md:
        for m in re.finditer(
            r"(?:正确答案|参考答案|答案|正确选项|唯一正确(?:选项)?)\s*[:：是为]?\s*"
            r"(?:\*\*)?([A-D](?:\s*[,，、/与和]\s*[A-D])*)",
            answer_md,
        ):
            keys: list[str] = []
            for cu in re.findall(r"[A-D]", m.group(1).upper()):
                if cu not in keys:
                    keys.append(cu)
            if keys:
                correct_lists.append(keys)

        if len(correct_lists) < len(groups):
            # Fallback: numbered sub-answer headings like "(1) ... **B**"
            numbered = re.findall(
                r"(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*|\()?(\d+)"
                r"(?:\)|\*\*|[.．、])\s*[^\n]*?\*\*([A-D])\*\*",
                answer_md,
            )
            if numbered and len(numbered) >= len(groups):
                correct_lists = [[ans.upper()] for _, ans in numbered[: len(groups)]]

    if not correct_lists:
        fallback_correct: list[str] = []
        if isinstance(raw_correct, list):
            for c in raw_correct:
                cu = str(c).strip().upper()[:1]
                if cu in {"A", "B", "C", "D"} and cu not in fallback_correct:
                    fallback_correct.append(cu)
        elif isinstance(raw_correct, str) and raw_correct.strip():
            for cu in re.findall(r"[A-D]", raw_correct.upper()):
                if cu not in fallback_correct:
                    fallback_correct.append(cu)
        elif answer_md:
            first_line = answer_md.strip().splitlines()[0] if answer_md.strip() else ""
            m2 = re.search(r"\b([A-D])\b", first_line)
            if m2:
                fallback_correct.append(m2.group(1))
        if fallback_correct:
            correct_lists.append(fallback_correct)

    sub_questions: list[dict[str, Any]] = []
    for idx, opts in enumerate(groups):
        corr = correct_lists[idx] if idx < len(correct_lists) else []
        sub_questions.append(
            {
                "index": idx,
                "options": opts,
                "correct_options": corr,
                "multi": len(corr) > 1,
            }
        )

    first = (
        sub_questions[0]
        if sub_questions
        else {"options": [], "correct_options": [], "multi": False}
    )
    return {
        "options": first["options"],
        "correct_options": first["correct_options"],
        "multi": first["multi"],
        "sub_questions": sub_questions,
    }


def _review_input(q: dict[str, Any]) -> dict[str, Any]:
    """Only authored content affects verification. Notes and practice state are independent."""
    return {
        "id": q["id"], "title": q["title"], "question_type": q["question_type"],
        "difficulty": q["difficulty"],
        **{
            key: next((b["content"] for b in q["blocks"] if b.get("type") == kind), "")
            for kind, key in (("stem", "stem_md"), ("answer", "answer_md"),
                              ("interactive", "interactive_html"))
        },
    }


def _round_number(
    conn: sqlite3.Connection,
    chapter_id: str,
    round_id: str,
    *,
    first: bool = True,
    imported: int | None = None,
) -> int:
    # Allocate on first INSERT. Later inserts follow the same batch across compactions.
    row = conn.execute(
        "SELECT round_number FROM question_units WHERE chapter_id = ? "
        "AND json_extract(extra_meta_json, '$.round_id') = ? LIMIT 1",
        (chapter_id, round_id),
    ).fetchone()
    if row:
        return int(row[0])
    if not first:
        raise ValueError("本轮习题已删除，已停止继续写入")
    # Restoring a library scans random question IDs, not rounds in chronological order.
    if imported and not conn.execute(
        "SELECT 1 FROM question_units WHERE chapter_id=? AND round_number=? LIMIT 1",
        (chapter_id, imported),
    ).fetchone():
        return imported
    return conn.execute(
        "SELECT COALESCE(MAX(round_number), 0) + 1 FROM question_units WHERE chapter_id = ?",
        (chapter_id,),
    ).fetchone()[0]


def _score(value: Any) -> int:
    if type(value) not in (float, int) or not 0 <= value <= 100:
        raise ValueError("AI 评分必须为 0 到 100 之间的数值，未记录分数，请重试")
    return round(value)


class PracticeConflict(Exception):
    def __init__(self):
        super().__init__("其他窗口已更新作答，本次未覆盖，请核对后再提交。")


class QuestionService:
    def __init__(
        self,
        db: Database,
        questions_dir: Path,
        course_fs: CourseFS,
        kb: KBService,
        course_service: CourseService,
        chapter_service: ChapterService,
    ) -> None:
        self._practice_lock = threading.Lock()
        self.db = db
        self.questions_dir = questions_dir
        self.questions_dir.mkdir(parents=True, exist_ok=True)
        self.course_fs = course_fs
        self.kb = kb
        self.course_service = course_service
        course_service.remove_question_files = self.remove_question_disk
        self.chapter_service = chapter_service

    # ---------- Disk Persistence Helpers ----------

    def question_dir(self, question_id: str) -> Path:
        return self.questions_dir / ascii_question_folder(question_id)

    def find_question_folder(self, question_id: str) -> Path | None:
        q_name = ascii_question_folder(question_id)
        cand = self.questions_dir / q_name
        if cand.is_dir():
            return cand
        cand_file = self.questions_dir / f"{q_name}.json"
        if cand_file.is_file():
            return self.questions_dir
        with self.db.session() as conn:
            row = conn.execute(
                """
                SELECT c.slug FROM question_units q
                JOIN courses c ON c.id = q.course_id
                WHERE q.id = ?
                """,
                (question_id,),
            ).fetchone()
        if row is not None:
            c_dir = self.course_fs.course_dir(row["slug"]) / "questions" / q_name
            if c_dir.is_dir():
                return c_dir
            c_file = self.course_fs.course_dir(row["slug"]) / "questions" / f"{q_name}.json"
            if c_file.is_file():
                return c_file.parent
        return None

    def _format_row(self, row: Any) -> dict[str, Any]:
        folder = self.find_question_folder(str(row["id"]))
        blocks = json.loads(row["blocks_json"]) if row["blocks_json"] else []
        extra_meta = json.loads(row["extra_meta_json"]) if row["extra_meta_json"] else {}
        review = json.loads(row["review_json"]) if row["review_json"] else {}
        kps = json.loads(row["knowledge_points_json"]) if row["knowledge_points_json"] else []
        title = str(row["title"] or "").strip()
        if not title:
            stem_blk = next((b for b in blocks if b.get("type") == "stem"), None)
            first_line = (
                str(stem_blk.get("content", "")).splitlines()[0].lstrip("#* ").strip()
                if stem_blk and stem_blk.get("content")
                else ""
            )
            title = first_line[:48] or f"Ch.{row['chapter_number']} 习题"

        norm_qtype = normalize_question_type(str(row["question_type"] or "calculation"))
        if norm_qtype == "choice":
            existing_cd = extra_meta.get("choice_data")
            if (
                not isinstance(existing_cd, dict)
                or not existing_cd.get("options")
                or not isinstance(existing_cd.get("sub_questions"), list)
                or not existing_cd.get("sub_questions")
            ):
                stem_c = next(
                    (str(b.get("content", "")) for b in blocks if b.get("type") == "stem"),
                    "",
                )
                ans_c = next(
                    (str(b.get("content", "")) for b in blocks if b.get("type") == "answer"),
                    "",
                )
                extracted = extract_choice_data(stem_c, ans_c)
                if extracted["options"]:
                    extra_meta = {**extra_meta, "choice_data": extracted}

        return {
            "id": row["id"],
            "course_id": row["course_id"],
            "course_title": row["course_title"] if "course_title" in row.keys() else "",
            "chapter_id": row["chapter_id"],
            "chapter_number": int(row["chapter_number"]),
            "chapter_title": row["chapter_title"] if "chapter_title" in row.keys() else "",
            "round_number": int(row["round_number"]),
            "question_type": norm_qtype,
            "title": title,
            "difficulty": str(row["difficulty"] or "medium"),
            "status": str(row["status"] or "todo"),
            "flagged": bool(row["flagged"]),
            "answer_revealed": bool(row["answer_revealed"]),
            "knowledge_points": kps,
            "extra_meta": extra_meta,
            "blocks": blocks,
            "review": review,
            "local_path": str(folder) if folder else "",
            "folder_exists": bool(folder and folder.is_dir()),
            "updated_at": row["updated_at"],
        }

    def _sync_question_disk(self, question_id: str) -> Path | None:
        item = self.get_question(question_id)
        if item is None:
            return None
        q_dir = self.question_dir(question_id)
        q_dir.mkdir(parents=True, exist_ok=True)
        # Save interactive HTML file alongside question.json when present
        inter_blk = next((b for b in item["blocks"] if b.get("type") == "interactive"), None)
        if inter_blk and str(inter_blk.get("content", "")).strip():
            atomic_write_text(q_dir / "interactive.html", str(inter_blk["content"]))
        else:
            (q_dir / "interactive.html").unlink(missing_ok=True)
        payload = {k: v for k, v in item.items() if k not in {"local_path", "folder_exists"}}
        atomic_write_json(q_dir / "question.json", payload)
        return q_dir

    def remove_question_disk(self, question_id: str, course_slug: str | None = None) -> None:
        q_name = ascii_question_folder(question_id)
        q_dir = self.questions_dir / q_name
        if q_dir.is_dir():
            shutil.rmtree(q_dir, ignore_errors=True)
        q_flat = self.questions_dir / f"{q_name}.json"
        if q_flat.is_file():
            q_flat.unlink(missing_ok=True)
        if course_slug:
            c_dir = self.course_fs.course_dir(course_slug) / "questions" / q_name
            if c_dir.is_dir():
                shutil.rmtree(c_dir, ignore_errors=True)
            c_dir.with_suffix(".json").unlink(missing_ok=True)

    # ---------- Dynamic Contiguous Round Compaction ----------

    def compact_chapter_rounds(self, chapter_id: str) -> dict[int, int]:
        with self.db.session() as conn:
            conn.execute("BEGIN IMMEDIATE")
            mapping, changed = self._compact_rounds(conn, chapter_id)
        for qid in changed:
            self._sync_question_disk(qid)
        return mapping

    @staticmethod
    def _compact_rounds(
        conn: sqlite3.Connection, chapter_id: str
    ) -> tuple[dict[int, int], list[str]]:
        if not chapter_id:
            return {}, []
        rows = conn.execute(
            "SELECT id, round_number FROM question_units WHERE chapter_id=? ORDER BY round_number",
            (chapter_id,),
        ).fetchall()
        mapping: dict[int, int] = {}
        changed = []
        now = datetime.now(UTC).isoformat()
        for row in rows:
            old = row["round_number"]
            new = mapping.setdefault(old, len(mapping) + 1)
            if old != new:
                conn.execute(
                    "UPDATE question_units SET round_number=?, updated_at=? WHERE id=?",
                    (new, now, row["id"]),
                )
                changed.append(row["id"])
        return mapping, changed

    def get_chapter_rounds_summary(self, chapter_id: str) -> list[dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute(
                """
                SELECT round_number, difficulty, question_type, updated_at
                FROM question_units
                WHERE chapter_id = ?
                ORDER BY round_number ASC, updated_at ASC
                """,
                (chapter_id,),
            ).fetchall()
        grouped: dict[int, dict[str, Any]] = {}
        for r in rows:
            rn = int(r["round_number"])
            entry = grouped.setdefault(
                rn,
                {
                    "round_number": rn,
                    "count": 0,
                    "difficulties": {},
                    "question_types": {},
                    "updated_at": r["updated_at"],
                },
            )
            entry["count"] += 1
            d = str(r["difficulty"])
            t = normalize_question_type(str(r["question_type"]))
            entry["difficulties"][d] = entry["difficulties"].get(d, 0) + 1
            entry["question_types"][t] = entry["question_types"].get(t, 0) + 1
            if str(r["updated_at"]) > str(entry["updated_at"]):
                entry["updated_at"] = r["updated_at"]
        return [grouped[k] for k in sorted(grouped.keys())]

    # ---------- Queries & CRUD ----------

    def list_questions(
        self,
        course_id: str | None = None,
        chapter_id: str | None = None,
        round_number: int | None = None,
        difficulty: str | None = None,
        question_type: str | None = None,
        status: str | None = None,
        flagged: bool | None = None,
        keyword: str | None = None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if course_id:
            clauses.append("q.course_id = ?")
            params.append(course_id)
        if chapter_id:
            clauses.append("q.chapter_id = ?")
            params.append(chapter_id)
        if round_number is not None:
            clauses.append("q.round_number = ?")
            params.append(int(round_number))
        if difficulty:
            clauses.append("q.difficulty = ?")
            params.append(difficulty)
        if question_type:
            norm_qtype = normalize_question_type(question_type)
            if norm_qtype == "calculation":
                clauses.append("q.question_type IN ('calculation', 'problem')")
            elif norm_qtype == "synthesis":
                clauses.append("q.question_type IN ('synthesis', 'creative')")
            else:
                clauses.append("q.question_type = ?")
                params.append(norm_qtype)
        if status:
            clauses.append("q.status = ?")
            params.append(status)
        if flagged is not None:
            clauses.append("q.flagged = ?")
            params.append(1 if flagged else 0)
        if keyword and keyword.strip():
            kw = f"%{keyword.strip()}%"
            clauses.append(
                "(q.title LIKE ? OR q.knowledge_points_json LIKE ? OR q.blocks_json LIKE ?)"
            )
            params.extend([kw, kw, kw])

        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"""
            SELECT q.*, c.title AS course_title, ch.title AS chapter_title
            FROM question_units q
            LEFT JOIN courses c ON c.id = q.course_id
            LEFT JOIN chapters ch ON ch.id = q.chapter_id
            {where}
            ORDER BY q.chapter_number ASC, q.round_number ASC, q.rowid ASC, q.id ASC
        """
        with self.db.session() as conn:
            rows = conn.execute(sql, tuple(params)).fetchall()
        return [self._format_row(r) for r in rows]

    def get_question(self, question_id: str) -> dict[str, Any] | None:
        with self.db.session() as conn:
            row = conn.execute(
                """
                SELECT q.*, c.title AS course_title, ch.title AS chapter_title
                FROM question_units q
                LEFT JOIN courses c ON c.id = q.course_id
                LEFT JOIN chapters ch ON ch.id = q.chapter_id
                WHERE q.id = ?
                """,
                (question_id,),
            ).fetchone()
        if row is None:
            return None
        return self._format_row(row)

    def get_question_html(self, question_id: str) -> str | None:
        item = self.get_question(question_id)
        if item is None:
            return None
        inter_blk = next((b for b in item["blocks"] if b.get("type") == "interactive"), None)
        if inter_blk and str(inter_blk.get("content", "")).strip():
            return str(inter_blk["content"])
        return None

    def update_question(
        self,
        question_id: str,
        status: str | None = None,
        flagged: bool | None = None,
        answer_revealed: bool | None = None,
        idea_md: str | None = None,
        title: str | None = None,
        difficulty: str | None = None,
        question_type: str | None = None,
        knowledge_points: list[str] | None = None,
        stem_md: str | None = None,
        answer_md: str | None = None,
        interactive_html: str | None = None,
    ) -> dict[str, Any] | None:
        existing = self.get_question(question_id)
        if existing is None:
            return None

        next_status = (
            status if status in {"todo", "mastered", "wrong"} else existing["status"]
        )
        next_flagged = existing["flagged"] if flagged is None else bool(flagged)
        next_revealed = (
            existing["answer_revealed"] if answer_revealed is None else bool(answer_revealed)
        )
        next_title = (
            title.strip()[:80]
            if isinstance(title, str) and title.strip()
            else existing["title"]
        )
        next_diff = (
            difficulty.strip().lower()
            if isinstance(difficulty, str) and difficulty.strip().lower() in DIFFICULTY_TIERS
            else existing["difficulty"]
        )
        next_qtype = (
            question_type.strip().lower()
            if isinstance(question_type, str) and question_type.strip().lower() in QUESTION_TYPES
            else existing["question_type"]
        )
        next_kps = (
            [str(k).strip() for k in knowledge_points if str(k).strip()][:6]
            if knowledge_points is not None
            else existing["knowledge_points"]
        )

        blocks = [dict(b) for b in existing["blocks"]]

        def _set_block(btype: str, content: str) -> None:
            for blk in blocks:
                if blk.get("type") == btype:
                    blk["content"] = content
                    return
            blocks.append({"type": btype, "content": content})

        if stem_md is not None:
            _set_block("stem", sanitize_markdown_content(stem_md))
        if answer_md is not None:
            _set_block("answer", sanitize_markdown_content(answer_md))
        if idea_md is not None:
            _set_block("idea", idea_md)
        if interactive_html is not None:
            cleaned_html = interactive_html.strip()
            if cleaned_html:
                _set_block(
                    "interactive",
                    sanitize_html_content(cleaned_html, title=next_title),
                )
            else:
                blocks = [b for b in blocks if b.get("type") != "interactive"]

        edited = dict(existing, title=next_title, difficulty=next_diff,
                      question_type=next_qtype, blocks=blocks)
        invalidate = _review_input(existing) != _review_input(edited)
        extra_meta = dict(existing.get("extra_meta") or {})
        if invalidate:
            self._sync_meta_after_content_edit(extra_meta, next_qtype, blocks)
        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            conn.execute(
                """
                UPDATE question_units
                SET review_json = CASE WHEN ? THEN '{"verified":false}' ELSE review_json END,
                    title = ?, difficulty = ?, question_type = ?, knowledge_points_json = ?,
                    extra_meta_json = ?, status = ?, flagged = ?, answer_revealed = ?,
                    blocks_json = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    invalidate,
                    next_title,
                    next_diff,
                    next_qtype,
                    json.dumps(next_kps, ensure_ascii=False),
                    json.dumps(extra_meta, ensure_ascii=False),
                    next_status,
                    1 if next_flagged else 0,
                    1 if next_revealed else 0,
                    json.dumps(blocks, ensure_ascii=False),
                    now,
                    question_id,
                ),
            )
        self._sync_question_disk(question_id)
        return self.get_question(question_id)

    @staticmethod
    def _sync_meta_after_content_edit(
        extra_meta: dict[str, Any], qtype: str, blocks: list[dict[str, Any]]
    ) -> None:
        """Rebuild choice_data and clear stale grading state when stem/answer changes."""
        extra_meta.pop("hint_md", None)
        stem_md = next((str(b.get("content") or "") for b in blocks if b.get("type") == "stem"), "")
        answer_md = next(
            (str(b.get("content") or "") for b in blocks if b.get("type") == "answer"), ""
        )
        if normalize_question_type(qtype) == "choice":
            cd = extract_choice_data(stem_md, answer_md)
            if cd.get("options"):
                extra_meta["choice_data"] = cd
            else:
                extra_meta.pop("choice_data", None)
        else:
            extra_meta.pop("choice_data", None)

        practice = extra_meta.get("practice")
        if isinstance(practice, dict):
            cleaned_practice = dict(practice)
            cleaned_practice.pop("choice_checked", None)
            cleaned_practice.pop("choice_correct", None)
            cleaned_practice.pop("choice_sub_answers", None)
            cleaned_practice.pop("ai_feedback", None)
            extra_meta["practice"] = cleaned_practice

    async def regenerate_question(
        self,
        question_id: str,
        settings: AppSettings,
        instruction: str = "",
        difficulty: str | None = None,
        question_type: str | None = None,
        llm_override: BaseLLMProvider | None = None,
    ) -> dict[str, Any] | None:
        existing = self.get_question(question_id)
        if existing is None:
            return None
        chapter_id = str(existing.get("chapter_id") or "")
        course_id = str(existing.get("course_id") or "")
        detail = self.chapter_service.get_chapter_detail(chapter_id) if chapter_id else None
        course = self.course_service.get_course(course_id) if course_id else None
        if detail is None or course is None:
            raise ValueError("Cannot regenerate question: source chapter or course missing")

        target_diff = (
            difficulty.strip().lower()
            if isinstance(difficulty, str) and difficulty.strip().lower() in DIFFICULTY_TIERS
            else existing["difficulty"]
        )
        target_type = (
            question_type.strip().lower()
            if isinstance(question_type, str) and question_type.strip().lower() in QUESTION_TYPES
            else existing["question_type"]
        )

        chapter_snippets: list[str] = []
        for b in detail.get("blocks", []):
            short_t = str(b.get("short_title") or "")
            content = str(b.get("content") or "")
            if b.get("block_type") == "interactive":
                chapter_snippets.append(f"[交互块 {short_t}] {b.get('summary', '')}")
            else:
                chapter_snippets.append(f"[{short_t}]\n{content[:1100]}")
        chapter_context = "\n\n".join(chapter_snippets)[:3400]

        rag_context = ""
        cat_ids = course.get("mounted_category_ids") or []
        if cat_ids:
            q_str = f"{detail['title']} {existing['title']} {instruction}".strip()
            hits = await self.kb.search(
                query=q_str,
                embedding_cfg=settings.models.embedding,
                category_ids=cat_ids,
                top_k=4,
            )
            rag_context = "\n\n".join(
                f"[{h['doc_title']} p.{h['page_start']}] {h['content'][:420]}" for h in hits
            )

        siblings = [
            q["title"]
            for q in self.list_questions(chapter_id=chapter_id)
            if q["id"] != question_id
        ][:20]

        slot = {
            "title": existing["title"],
            "difficulty": target_diff,
            "question_type": target_type,
            "knowledge_points": existing["knowledge_points"] or [detail["title"]],
            "source_mode": str((existing.get("extra_meta") or {}).get("source_mode") or "hybrid"),
            "sub_plan": (
                "多小问梯度递进：具体实例/文本切入 → 核心机制分析或推导 → 边界反例或综合迁移"
            ),
        }

        llm = llm_override or resolve_llm_provider(settings, role="chapter")
        authored = await self._author_single_question(
            llm=llm,
            course=course,
            detail=detail,
            slot=slot,
            direction=instruction.strip() or f"请重新命制并优化原题「{existing['title']}」",
            chapter_context=chapter_context,
            rag_context=rag_context,
            prior_titles=siblings,
        )

        latest = self.get_question(question_id)
        if latest is None:
            return None
        if _review_input(latest) != _review_input(existing):
            raise ValueError("生成期间原题已修改，已保留手动编辑")
        existing = latest
        existing_idea = next(
            (str(b.get("content", "")) for b in existing["blocks"] if b.get("type") == "idea"),
            "",
        )
        new_blocks: list[dict[str, Any]] = [
            {"type": "stem", "content": authored["stem_md"]},
            {"type": "idea", "content": existing_idea},
            {"type": "answer", "content": authored["answer_md"]},
        ]
        if target_type == "interactive" and authored.get("interactive_html"):
            safe_html = sanitize_html_content(
                authored["interactive_html"], title=authored["title"]
            )
            new_blocks.insert(1, {"type": "interactive", "content": safe_html})

        extra_meta = dict(existing.get("extra_meta") or {})
        extra_meta.pop("practice", None)
        extra_meta.update(
            {
                "source_mode": authored["source_mode"],
                "source_citations": authored["source_citations"],
                "sub_question_count": authored["sub_question_count"],
                "regenerated_at": datetime.now(UTC).isoformat(),
            }
        )
        if authored.get("choice_data"):
            extra_meta["choice_data"] = authored["choice_data"]
        else:
            extra_meta.pop("choice_data", None)
        if authored.get("hint_md"):
            extra_meta["hint_md"] = authored["hint_md"]
        else:
            extra_meta.pop("hint_md", None)

        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            conn.execute(
                """
                UPDATE question_units
                SET title = ?, difficulty = ?, question_type = ?,
                    knowledge_points_json = ?, extra_meta_json = ?,
                    blocks_json = ?, review_json = '{"verified":false}', updated_at = ?
                WHERE id = ?
                """,
                (
                    authored["title"],
                    target_diff,
                    target_type,
                    json.dumps(authored["knowledge_points"], ensure_ascii=False),
                    json.dumps(extra_meta, ensure_ascii=False),
                    json.dumps(new_blocks, ensure_ascii=False),
                    now,
                    question_id,
                ),
            )
        self._sync_question_disk(question_id)
        updated = self.get_question(question_id)
        if updated is not None:
            await self._verify_question_batch(llm, [updated])
        return self.get_question(question_id)

    def export_questions_markdown(
        self,
        scope: str,
        question_id: str | None = None,
        question_ids: list[str] | None = None,
        course_id: str | None = None,
        chapter_id: str | None = None,
        round_number: int | None = None,
        include_answers: bool = True,
        include_ideas: bool = True,
    ) -> dict[str, Any]:
        items: list[dict[str, Any]] = []
        if scope == "single" and question_id:
            one = self.get_question(question_id)
            if one is not None:
                items = [one]
        elif scope == "selected" and question_ids:
            wanted = {str(qid) for qid in question_ids}
            all_q = self.list_questions()
            by_id = {q["id"]: q for q in all_q if q["id"] in wanted}
            items = [by_id[qid] for qid in question_ids if qid in by_id]
        elif scope == "round" and chapter_id and round_number is not None:
            items = self.list_questions(chapter_id=chapter_id, round_number=int(round_number))
        elif scope == "chapter" and chapter_id:
            items = self.list_questions(chapter_id=chapter_id)
        elif scope == "all":
            items = self.list_questions(course_id=course_id)
        else:
            raise ValueError("导出范围缺少对应的题目、章节或轮次")

        exported_at = datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")
        type_zh = QUESTION_TYPE_ZH
        status_zh = {"todo": "未做", "mastered": "已掌握", "wrong": "错题"}

        def _callout(kind: str, heading: str, body: str) -> str:
            lines = body.strip().splitlines() or ["_空_"]
            quoted = "\n".join(f"> {line}" if line.strip() else ">" for line in lines)
            return f"> [!{kind}]- {heading}\n{quoted}"

        if scope == "single" and items:
            doc_title = items[0]["title"]
            filename = f"organon_q_{items[0]['id'][:10]}.md"
        elif scope == "round" and items:
            doc_title = (
                f"{items[0]['course_title']} · Ch.{items[0]['chapter_number']} "
                f"第 {round_number} 轮习题"
            )
            filename = f"organon_ch{items[0]['chapter_number']}_round{round_number}.md"
        elif scope == "chapter" and items:
            doc_title = (
                f"{items[0]['course_title']} · Ch.{items[0]['chapter_number']} "
                f"{items[0]['chapter_title']} 全部习题"
            )
            filename = f"organon_ch{items[0]['chapter_number']}_all_questions.md"
        elif scope == "selected":
            doc_title = f"Organon 精选练习题（共 {len(items)} 题）"
            filename = f"organon_selected_{len(items)}_questions.md"
        else:
            doc_title = f"Organon 全部练习题库（共 {len(items)} 题）"
            filename = "organon_all_questions.md"

        tags = sorted(
            {
                kp
                for q in items
                for kp in (q.get("knowledge_points") or [])
                if isinstance(kp, str) and kp.strip()
            }
        )[:16]

        parts: list[str] = [
            "---",
            f'title: "{doc_title.replace(chr(34), chr(39))}"',
            f'exported_at: "{exported_at}"',
            f"scope: {scope}",
            f"count: {len(items)}",
            "tags:",
            "  - organon",
            "  - practice",
            *[f'  - "{t.replace(chr(34), chr(39))}"' for t in tags],
            "---",
            "",
            f"# {doc_title}",
            "",
            f"> 导出时间：{exported_at} · 题目数量：{len(items)}",
            "",
        ]

        if not items:
            parts.append("_当前导出范围内暂无题目。_\n")
            return {"filename": filename, "count": 0, "markdown": "\n".join(parts)}

        for idx, q in enumerate(items, start=1):
            stem = next((b["content"] for b in q["blocks"] if b.get("type") == "stem"), "")
            idea = next((b["content"] for b in q["blocks"] if b.get("type") == "idea"), "")
            answer = next((b["content"] for b in q["blocks"] if b.get("type") == "answer"), "")
            has_inter = any(
                b.get("type") == "interactive" and str(b.get("content", "")).strip()
                for b in q["blocks"]
            )
            t_label = type_zh.get(q["question_type"], q["question_type"])
            s_label = status_zh.get(q["status"], q["status"])
            kps_str = " ".join(f"`#{k}`" for k in (q.get("knowledge_points") or []))

            parts.append(f"## {idx}. {q['title']}")
            meta_bits = [
                f"课程：**{q['course_title'] or q['course_id']}**",
                f"章节：Ch.{q['chapter_number']} {q['chapter_title'] or ''}".strip(),
                f"轮次：第 {q['round_number']} 轮",
                f"题型：{t_label}",
                f"难度：`{q['difficulty']}`",
                f"状态：{s_label}",
            ]
            if q.get("flagged"):
                meta_bits.append("已标记")
            parts.append(" · ".join(meta_bits))
            if kps_str:
                parts.append(f"\n知识点：{kps_str}")
            parts.append("")
            parts.append(stem.strip() or "_无题干_")
            if has_inter:
                parts.append(
                    "\n> [!note] 本题附带交互式 HTML 画布，可在 Organon 题库中交互作答。"
                )
            if include_ideas and idea.strip():
                parts.append("")
                parts.append(_callout("tip", "个人想法与解法", idea))
            if include_answers and answer.strip():
                parts.append("")
                parts.append(_callout("success", "参考答案与分步解析", answer))
            parts.append("\n---\n")

        return {
            "filename": filename,
            "count": len(items),
            "markdown": "\n".join(parts),
        }

    def delete_question(self, question_id: str) -> dict[str, Any] | None:
        with self.db.session() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                """
                SELECT q.id, q.chapter_id, c.slug AS course_slug
                FROM question_units q
                LEFT JOIN courses c ON c.id = q.course_id
                WHERE q.id = ?
                """,
                (question_id,),
            ).fetchone()
            if row is None:
                return None
            chapter_id = str(row["chapter_id"] or "")
            course_slug = str(row["course_slug"] or "") or None
            conn.execute("DELETE FROM question_units WHERE id = ?", (question_id,))

            round_mapping, changed = self._compact_rounds(conn, chapter_id)
        self.remove_question_disk(question_id, course_slug=course_slug)
        for qid in changed:
            self._sync_question_disk(qid)
        return {
            "deleted": True,
            "chapter_id": chapter_id,
            "round_mapping": round_mapping,
            "rounds": self.get_chapter_rounds_summary(chapter_id) if chapter_id else [],
        }

    def delete_round(self, chapter_id: str, round_number: int) -> dict[str, Any]:
        with self.db.session() as conn:
            conn.execute("BEGIN IMMEDIATE")
            rows = conn.execute(
                """
                SELECT q.id, c.slug AS course_slug
                FROM question_units q
                LEFT JOIN courses c ON c.id = q.course_id
                WHERE q.chapter_id = ? AND q.round_number = ?
                """,
                (chapter_id, int(round_number)),
            ).fetchall()
            deleted_ids = [(str(r["id"]), str(r["course_slug"] or "") or None) for r in rows]
            if deleted_ids:
                conn.execute(
                    "DELETE FROM question_units WHERE chapter_id = ? AND round_number = ?",
                    (chapter_id, int(round_number)),
                )

            round_mapping, changed = self._compact_rounds(conn, chapter_id)
        for qid, c_slug in deleted_ids:
            self.remove_question_disk(qid, course_slug=c_slug)
        for qid in changed:
            self._sync_question_disk(qid)
        return {
            "deleted_count": len(deleted_ids),
            "chapter_id": chapter_id,
            "round_mapping": round_mapping,
            "rounds": self.get_chapter_rounds_summary(chapter_id),
        }

    def refresh_from_disk(self, *, prune_missing: bool = True) -> dict[str, Any]:
        """Scan global questions_dir & course-local questions/ to sync SQLite + compact rounds."""
        self.questions_dir.mkdir(parents=True, exist_ok=True)
        removed = 0
        imported = 0
        updated = 0
        if prune_missing:
            with self.db.session() as conn:
                rows = conn.execute("SELECT id, updated_at FROM question_units").fetchall()
            missing = [r for r in rows if self.find_question_folder(r["id"]) is None]
            if missing:
                with self.db.session() as conn:
                    conn.execute("BEGIN IMMEDIATE")
                    affected = set()
                    for r in missing:
                        gone = conn.execute(
                            "DELETE FROM question_units WHERE id=? AND updated_at=? "
                            "RETURNING chapter_id", (r["id"], r["updated_at"]),
                        ).fetchone()
                        if gone:
                            affected.add(gone[0])
                            removed += 1
                    changed = [
                        qid for ch in affected if ch for qid in self._compact_rounds(conn, ch)[1]
                    ]
                for qid in changed:
                    self._sync_question_disk(qid)

        candidate_files: list[Path] = []
        candidate_files.extend(sorted(self.questions_dir.glob("q_*/question.json")))
        candidate_files.extend(sorted(self.questions_dir.glob("q_*.json")))
        if self.course_fs.courses_dir.is_dir():
            for c_sub in sorted(self.course_fs.courses_dir.iterdir()):
                q_root = c_sub / "questions"
                if q_root.is_dir():
                    candidate_files.extend(sorted(q_root.glob("q_*/question.json")))
                    candidate_files.extend(sorted(q_root.glob("q_*.json")))

        touched = set()
        for path in candidate_files:
            result = self.sync_question_file(path)
            if result:
                created, chapter_id = result
                imported += int(created)
                updated += int(not created)
                if created and chapter_id:
                    touched.add(chapter_id)
        for chapter_id in touched:
            self.compact_chapter_rounds(chapter_id)
        return {
            "questions": self.list_questions(),
            "removed_count": removed,
            "imported_count": imported,
            "updated_count": updated,
        }

    def sync_question_file(self, path: Path) -> tuple[bool, str | None] | None:
        """Import a single complete question. Ignore partial files and our own unchanged writes."""
        with self.db.session() as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                data = read_json(path)
            except (OSError, ValueError):
                return None
            if not isinstance(data, dict) or not data.get("id") or not data.get("course_id"):
                return None
            qid, cid = str(data["id"]), str(data["course_id"])
            course = conn.execute("SELECT slug FROM courses WHERE id=?", (cid,)).fetchone()
            if not course:
                return None
            name = ascii_question_folder(qid)
            roots = [self.questions_dir, self.course_fs.course_dir(course["slug"]) / "questions"]
            candidates = [p for root in roots for p in (
                root / name / "question.json", root / f"{name}.json"
            )]
            if next((p for p in candidates if p.is_file()), None) != path or path.is_symlink():
                return None
            blocks = data.get("blocks")
            if not isinstance(blocks, list) or not blocks or any(
                not isinstance(b, dict) or not isinstance(b.get("content"), str)
                or b.get("type") not in ("stem", "answer", "interactive", "idea")
                for b in blocks
            ):
                return None
            kinds = {b["type"] for b in blocks}
            if "stem" not in kinds or len(kinds) != len(blocks):
                return None
            row = conn.execute("SELECT * FROM question_units WHERE id=?", (qid,)).fetchone()
            old = self._format_row(row) if row else {}
            chapter_id = data.get("chapter_id", old.get("chapter_id"))
            if row and (cid != row["course_id"] or chapter_id != row["chapter_id"]):
                return None
            if chapter_id and (not isinstance(chapter_id, str) or not conn.execute(
                "SELECT 1 FROM chapters WHERE id=? AND course_id=?", (chapter_id, cid)
            ).fetchone()):
                return None
            if row:
                # A stale disk snapshot must not undo a newer edit or round compaction.
                stamp = data.get("updated_at")
                if isinstance(stamp, str) and stamp and stamp < old["updated_at"]:
                    return None
                for b in old["blocks"]:
                    if b["type"] in ("idea", "answer") and b["type"] not in kinds:
                        blocks.append(b)
            item = {**old, **data, "blocks": blocks}
            meta = item.get("extra_meta", {})
            kps = item.get("knowledge_points", [])
            if not isinstance(meta, dict) or not isinstance(kps, list):
                return None
            try:
                number = max(1, int(item.get("round_number", 1)))
                chapter_number = int(item.get("chapter_number", 0))
            except (TypeError, ValueError, OverflowError):
                return None
            if row:
                number = old["round_number"]
                if "round_id" in old["extra_meta"]:
                    meta["round_id"] = old["extra_meta"]["round_id"]
                if all(item[k] == old[k] for k in (
                    "title", "difficulty", "question_type", "status", "flagged",
                    "answer_revealed", "blocks", "knowledge_points", "extra_meta",
                )):
                    return None
                if _review_input(item) != _review_input(old):
                    self._sync_meta_after_content_edit(meta, item["question_type"], blocks)
                review = old["review"] if _review_input(item) == _review_input(old) else {
                    "verified": False, "notes": "题目已从磁盘更新，待复核",
                }
            else:
                batch_id = meta.get("round_id")
                if chapter_id and isinstance(batch_id, str) and batch_id:
                    number = _round_number(conn, chapter_id, batch_id, imported=number)
                review = data.get("review", {})
                if not isinstance(review, dict):
                    return None
            now = datetime.now(UTC).isoformat()
            conn.execute(
                """INSERT INTO question_units(
                    id, course_id, chapter_id, chapter_number, round_number, question_type,
                    title, difficulty, status, flagged, answer_revealed, knowledge_points_json,
                    extra_meta_json, blocks_json, review_json, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    question_type=excluded.question_type, title=excluded.title,
                    difficulty=excluded.difficulty, status=excluded.status,
                    flagged=excluded.flagged,
                    answer_revealed=excluded.answer_revealed, blocks_json=excluded.blocks_json,
                    knowledge_points_json=excluded.knowledge_points_json,
                    extra_meta_json=excluded.extra_meta_json, review_json=excluded.review_json,
                    updated_at=excluded.updated_at""",
                (qid, cid, chapter_id, chapter_number, number,
                 normalize_question_type(item.get("question_type")), str(item.get("title", "")),
                 str(item.get("difficulty", "medium")), str(item.get("status", "todo")),
                 bool(item.get("flagged")), bool(item.get("answer_revealed")),
                 json.dumps(kps, ensure_ascii=False), json.dumps(meta, ensure_ascii=False),
                 json.dumps(blocks, ensure_ascii=False), json.dumps(review, ensure_ascii=False),
                 now),
            )
        if path == self.question_dir(qid) / "question.json":
            self._sync_question_disk(qid)
        return row is None, chapter_id

    # ---------- Chapter Practice Question Generation + Precision Verification ----------

    async def generate_chapter_questions_stream(
        self,
        chapter_id: str,
        settings: AppSettings,
        direction: str = "",
        difficulty_tier: str = "medium",
        count: int = 10,
        question_types: list[str] | None = None,
        replace_round_number: int | None = None,
        llm_override: BaseLLMProvider | None = None,
    ) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        detail = self.chapter_service.get_chapter_detail(chapter_id)
        if detail is None:
            yield ("error", {"message": "Chapter not found"})
            return
        if not detail.get("blocks"):
            yield ("error", {"message": "必须先生成本章文档才能生成练习题"})
            return
        course = self.course_service.require_course_folder(detail["course_id"])

        norm_tier = (
            difficulty_tier.strip().lower()
            if difficulty_tier.strip().lower() in DIFFICULTY_TIERS
            else "medium"
        )
        n = max(1, min(int(count), 30))
        diff_plan = compute_difficulty_plan(norm_tier, n)
        type_plan = compute_type_plan(question_types, n)

        # Ensure existing rounds are tightly numbered before assigning next round
        self.compact_chapter_rounds(chapter_id)
        replace_target: int | None = None
        with self.db.session() as conn:
            if replace_round_number is not None:
                exists_target = conn.execute(
                    "SELECT 1 FROM question_units WHERE chapter_id = ? AND round_number = ? "
                    "LIMIT 1",
                    (chapter_id, int(replace_round_number)),
                ).fetchone()
                if exists_target:
                    replace_target = int(replace_round_number)
            row = conn.execute(
                "SELECT COALESCE(MAX(round_number), 0) AS max_r "
                "FROM question_units WHERE chapter_id = ?",
                (chapter_id,),
            ).fetchone()
            next_round = replace_target if replace_target is not None else (
                int(row["max_r"]) + 1 if row else 1
            )
            if replace_target is not None:
                prior_rows = conn.execute(
                    "SELECT title FROM question_units "
                    "WHERE chapter_id = ? AND round_number != ? "
                    "ORDER BY round_number DESC LIMIT 20",
                    (chapter_id, replace_target),
                ).fetchall()
            else:
                prior_rows = conn.execute(
                    "SELECT title FROM question_units WHERE chapter_id = ? "
                    "ORDER BY round_number DESC LIMIT 20",
                    (chapter_id,),
                ).fetchall()
            prior_titles = [str(r["title"]) for r in prior_rows if r["title"]]

        action_verb = "重新生成" if replace_target is not None else "生成"
        yield (
            "status",
            {
                "stage": "preparing",
                "message": (
                    f"正在检索本章知识库与正文要点，"
                    f"准备{action_verb}第 {next_round} 轮（共 {n} 题）..."
                ),
            },
        )

        # Gather chapter blocks summary + RAG context
        chapter_context = "\n\n".join(
            f"[块 {b['ord'] + 1} · {b['block_type']}] {b['short_title']}：{b['summary']}\n"
            f"{b['content'][:650]}"
            for b in detail.get("blocks", [])[:8]
        ) or f"章节概述：{detail['summary_md']}"

        cat_ids = course["mounted_category_ids"]
        if cat_ids and settings.rag.auto_refresh_before_generation:
            await asyncio.to_thread(self.kb.sync_for_generation)
        rag_hits = (
            await self.kb.search(
                query=f"{detail['title']} {detail['summary_md']} {direction}".strip(),
                embedding_cfg=settings.models.embedding,
                category_ids=cat_ids,
                top_k=settings.rag.question_top_k,
                enable_doc_diversity=settings.rag.enable_doc_diversity,
            )
            if cat_ids
            else []
        )
        rag_context = "\n\n".join(
            f"[教材 RAG: {h['doc_title']} p.{h['page_start']} · {h['heading_path']}]\n"
            f"{h['content'][:600]}"
            for h in rag_hits
        ) or "（本章未挂载外部教材 RAG，可基于严谨学科理论自主命题）"

        llm = llm_override or resolve_llm_provider(settings, role="chapter")

        # Stage 1: Blueprint covering entire chapter
        slots_spec = [
            {"index": i + 1, "difficulty": diff_plan[i], "question_type": type_plan[i]}
            for i in range(n)
        ]
        yield (
            "status",
            {"stage": "planning", "message": f"正在规划第 {next_round} 轮 {n} 道精选习题蓝图..."},
        )

        bp_system = (
            "你是 Organon 全学科课程命题组长。请严格按给定的题号、难度与题型配比，"
            "为整章规划高质量习题蓝图。\n"
            "要求：\n"
            "1. 全套题目必须覆盖本章全部核心知识点，避免重复（避开已有题目）；\n"
            "2. 学科自适应：理工/数学/CS/量化课重公式推导、非退化实例与代码；人文/文学/历史/"
            "哲学/社科/语言课重文本细读、原著案例对照、理论脉络辨析与反例质询，"
            "严禁强行编造数值模拟、量化打分公式或矩阵；\n"
            "3. 题目来源可以是教材 RAG 经典题改编（rag）、原创命题（llm）或混合（hybrid）；\n"
            "4. 每道题尽量设计 2~4 个递进小问"
            "（梯度曲线：具体实例/文本切入 → 核心机制分析或推导 → 边界反例/迁移推广）；\n"
            "5. 若题型为 interactive，必须设计一道真正依赖贴合学科形态的交互式 HTML "
            "组件（如参数实验、叙事弧线、脉络对比或概念图谱）才能作答的题；\n"
            "严格只返回 JSON 数组（长度与输入槽位完全一致）：\n"
            '[{"index": 1, "title": "6-18字精炼题目标题", '
            '"knowledge_points": ["知识点1", "知识点2"], '
            '"source_mode": "rag|llm|hybrid", "sub_plan": "小问梯度设计简述"}]'
        )
        bp_user = (
            f"课程：《{course['title']}》（难度：{course.get('difficulty', 'intermediate')}）\n"
            f"章节：第 {detail['chapter_number']} 章《{detail['title']}》\n"
            f"章节概述：{detail['summary_md']}\n"
            f"用户出题方向：{direction.strip() or '全面覆盖本章核心内容与重难点'}\n"
            f"本轮槽位配置（严格按顺序和属性）：{json.dumps(slots_spec, ensure_ascii=False)}\n"
            f"本章节已有题目（请避免重复）：{json.dumps(prior_titles, ensure_ascii=False)}\n\n"
            f"本章内容摘录：\n{chapter_context[:3500]}\n\n"
            f"教材 RAG 参考：\n{rag_context[:3000]}"
        )
        try:
            bp_raw = await llm.complete(
                [LLMMessage("system", bp_system), LLMMessage("user", bp_user)],
                temperature=0.35,
            )
            bp_data = extract_json_payload(bp_raw)
            if not isinstance(bp_data, list) or not bp_data:
                raise ValueError("empty blueprint")
        except Exception:
            yield ("status", {
                "stage": "planning",
                "message": "蓝图生成失败，改用默认题型计划。每道题仍需模型命制和审校。",
            })
            bp_data = [
                {
                    "index": i + 1,
                    "title": f"{detail['title'][:12]} · 核心题 {i + 1}",
                    "knowledge_points": [detail["title"][:16]],
                    "source_mode": "hybrid" if rag_hits else "llm",
                    "sub_plan": (
                        "(1) 具体案例/直觉切入 → (2) 核心机制剖析或推导 → (3) 边界反例与迁移"
                    ),
                }
                for i in range(n)
            ]

        plan_items: list[dict[str, Any]] = []
        for i in range(n):
            raw_item = bp_data[i] if i < len(bp_data) and isinstance(bp_data[i], dict) else {}
            src = str(raw_item.get("source_mode", "hybrid" if rag_hits else "llm")).lower()
            if src not in {"rag", "llm", "hybrid"}:
                src = "hybrid" if rag_hits else "llm"
            kps = raw_item.get("knowledge_points")
            kp_list = (
                [str(k).strip() for k in kps if str(k).strip()][:5]
                if isinstance(kps, list)
                else [detail["title"][:16]]
            )
            plan_items.append(
                {
                    "index": i + 1,
                    "id": uuid.uuid4().hex[:12],
                    "difficulty": diff_plan[i],
                    "question_type": type_plan[i],
                    "title": str(raw_item.get("title") or f"第 {i + 1} 题").strip()[:48],
                    "knowledge_points": kp_list or [detail["title"][:16]],
                    "source_mode": src,
                    "sub_plan": str(raw_item.get("sub_plan") or "由浅入深多小问梯度").strip(),
                }
            )

        yield (
            "plan",
            {
                "round_number": next_round,
                "difficulty_tier": norm_tier,
                "count": n,
                "items": plan_items,
            },
        )

        # Stage 2: Author each question serially with atomic persistence
        round_id = uuid.uuid4().hex
        created_questions: list[dict[str, Any]] = []
        authored_titles: list[str] = list(prior_titles)

        for idx, slot in enumerate(plan_items):
            yield (
                "status",
                {
                    "stage": "authoring",
                    "current": idx + 1,
                    "total": n,
                    "message": (
                        f"正在命制第 {idx + 1}/{n} 题："
                        f"「{slot['title']}」({slot['question_type']} · {slot['difficulty']})..."
                    ),
                },
            )
            q_payload = await self._author_single_question(
                llm=llm,
                course=course,
                detail=detail,
                slot=slot,
                direction=direction,
                chapter_context=chapter_context,
                rag_context=rag_context,
                prior_titles=authored_titles[-15:],
            )

            qid = slot["id"]
            now = datetime.now(UTC).isoformat()
            blocks: list[dict[str, Any]] = [
                {"type": "stem", "content": q_payload["stem_md"]},
            ]
            extra_meta: dict[str, Any] = {
                "source_mode": q_payload["source_mode"],
                "source_citations": q_payload["source_citations"],
                "requested_tier": norm_tier,
                "direction": direction.strip(),
                "sub_question_count": q_payload["sub_question_count"],
                "order_in_round": idx + 1,
                "round_id": round_id,
            }
            if q_payload.get("choice_data"):
                extra_meta["choice_data"] = q_payload["choice_data"]
            if q_payload.get("hint_md"):
                extra_meta["hint_md"] = q_payload["hint_md"]
            if slot["question_type"] == "interactive" and q_payload.get("interactive_html"):
                clean_html = sanitize_html_content(
                    str(q_payload["interactive_html"]), title=slot["title"]
                )
                blocks.append({"type": "interactive", "content": clean_html})
                extra_meta["interactive_html_filename"] = "interactive.html"

            blocks.append({"type": "answer", "content": q_payload["answer_md"]})
            blocks.append({"type": "idea", "content": ""})

            review_info = {
                "verified": False,
                "checks": ["format_sanitized"],
                "notes": "",
            }

            with self.db.session() as conn:
                conn.execute("BEGIN IMMEDIATE")
                if not conn.execute(
                    "SELECT 1 FROM chapters WHERE id=? AND course_id=?", (chapter_id, course["id"])
                ).fetchone():
                    raise ValueError("原章节已删除，已停止生成习题")
                next_round = _round_number(conn, chapter_id, round_id, first=idx == 0)
                conn.execute(
                    """
                    INSERT INTO question_units(
                        id, course_id, chapter_id, chapter_number, round_number,
                        question_type, title, difficulty, status, flagged,
                        answer_revealed, knowledge_points_json, extra_meta_json,
                        blocks_json, review_json, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'todo', 0, 0, ?, ?, ?, ?, ?)
                    """,
                    (
                        qid,
                        course["id"],
                        chapter_id,
                        int(detail["chapter_number"]),
                        next_round,
                        slot["question_type"],
                        q_payload["title"],
                        slot["difficulty"],
                        json.dumps(q_payload["knowledge_points"], ensure_ascii=False),
                        json.dumps(extra_meta, ensure_ascii=False),
                        json.dumps(blocks, ensure_ascii=False),
                        json.dumps(review_info, ensure_ascii=False),
                        now,
                    ),
                )
            self._sync_question_disk(qid)
            saved = self.get_question(qid)
            if saved is not None:
                created_questions.append(saved)
                authored_titles.append(saved["title"])
                yield ("question_saved", {"index": idx + 1, "total": n, "question": saved})

        # Stage 3: Precision verification & mathematical review pass (batches of 5)
        yield (
            "status",
            {
                "stage": "reviewing",
                "message": f"正在对本轮 {len(created_questions)} 道题进行事实准确性与逻辑审校...",
            },
        )
        review_fixed = 0
        for start in range(0, len(created_questions), 5):
            batch = created_questions[start : start + 5]
            fixed_in_batch = await self._verify_question_batch(llm, batch)
            review_fixed += fixed_in_batch

        if replace_target is not None:
            replaced_old_ids: list[str] = []
            synced_ids: list[str] = []
            with self.db.session() as conn:
                conn.execute("BEGIN IMMEDIATE")
                old_rows = conn.execute(
                    "SELECT id FROM question_units WHERE chapter_id = ? AND round_number = ? "
                    "AND COALESCE(json_extract(extra_meta_json, '$.round_id'), '') != ?",
                    (chapter_id, replace_target, round_id),
                ).fetchall()
                replaced_old_ids = [str(r["id"]) for r in old_rows]
                if replaced_old_ids:
                    marks = ",".join("?" for _ in replaced_old_ids)
                    conn.execute(
                        f"DELETE FROM question_units WHERE id IN ({marks})",
                        replaced_old_ids,
                    )
                new_rows = conn.execute(
                    "SELECT id FROM question_units WHERE chapter_id = ? "
                    "AND json_extract(extra_meta_json, '$.round_id') = ?",
                    (chapter_id, round_id),
                ).fetchall()
                new_ids = [str(r["id"]) for r in new_rows]
                if new_ids:
                    now_swap = datetime.now(UTC).isoformat()
                    conn.execute(
                        "UPDATE question_units SET round_number = ?, updated_at = ? "
                        "WHERE chapter_id = ? "
                        "AND json_extract(extra_meta_json, '$.round_id') = ?",
                        (replace_target, now_swap, chapter_id, round_id),
                    )
                _, compacted_ids = self._compact_rounds(conn, chapter_id)
                synced_ids = list(dict.fromkeys([*new_ids, *compacted_ids]))
            for old_qid in replaced_old_ids:
                self.remove_question_disk(old_qid, course_slug=course["slug"])
            for sid in synced_ids:
                self._sync_question_disk(sid)

        with self.db.session() as conn:
            next_round = _round_number(conn, chapter_id, round_id, first=False)
        refreshed_round = self.list_questions(chapter_id=chapter_id, round_number=next_round)
        yield (
            "review",
            {
                "round_number": next_round,
                "checked": sum("numerical_logic_review" in q["review"].get("checks", [])
                               for q in refreshed_round),
                "fixed": review_fixed,
            },
        )
        yield (
            "done",
            {
                "round_number": next_round,
                "count": len(refreshed_round),
                "questions": refreshed_round,
                "rounds": self.get_chapter_rounds_summary(chapter_id),
            },
        )

    async def _author_single_question(
        self,
        llm: BaseLLMProvider,
        course: dict[str, Any],
        detail: dict[str, Any],
        slot: dict[str, Any],
        direction: str,
        chapter_context: str,
        rag_context: str,
        prior_titles: list[str],
    ) -> dict[str, Any]:
        qtype = slot["question_type"]
        diff = slot["difficulty"]
        type_desc = QUESTION_TYPE_LABELS.get(qtype, qtype)

        from organon.services.chapter_service import INTERACTIVE_THEME_CONTRACT

        interactive_rule = (
            "【交互题强制要求】必须输出字段 interactive_html（完整独立 HTML5 文档，"
            "<!doctype html> 开头，</html> 结尾，零外部 CDN 依赖，内联 CSS/JS/Canvas/SVG）。\n"
            "题目设问必须真正依赖该交互组件（如理工课的画布/参数调节/填数验证，或人文社科课的"
            "叙事弧线/脉络对比/概念图谱/文本结构标注），脱离该交互组件则题目无法成立；\n"
            "同时在 stem_md 中清晰指引学生如何操作交互组件完成各小问。\n"
            f"{INTERACTIVE_THEME_CONTRACT}\n"
            if qtype == "interactive"
            else 'interactive_html 字段请留空字符串 ""。\n'
        )

        sys_prompt = (
            "你是顶尖大学与科研级全学科课程命题专家。请严格命制 1 道高质量、严谨自洽的练习题。\n"
            f"本题题型：{qtype} — {type_desc}\n"
            f"本题难度：{diff}（easy=基础直觉与直接应用，medium=标准分析与综合，"
            "hard=深度论证/构造反例/复杂边界，expert=研究级推广/跨体系融通/高阶迁移）\n"
            "硬性质量标准：\n"
            "1. 学科自适应：理工/数学/CS/量化类题目须保证数值、公式与代码 100% 精确自洽，"
            "数值/矩阵实例优先使用非退化例子（避免全 0/1/2）；人文/文学/历史/哲学/社科/语言类"
            "题目须聚焦文本细读、原著案例对照、理论脉络辨析与反例质询，严禁强行编造数值模拟、"
            "量化打分公式、矩阵或无意义的脚本；\n"
            "2. 尽量设置 2~4 个有梯度曲线的小问"
            "（(1) 具体实例/文本切入 → (2) 核心机制分析、证明或计算 → (3) 反例/边界/迁移推广）；\n"
            "3. 若为选择题（choice），必须是纯客观选择题（只能通过选项作答，不可混入简答/填空），"
            "清晰列出 A/B/C/D 四个具诊断性的选项（统一写为 `A. 选项内容`，"
            "禁止写成 `**A.**` 或在 `**` 后加空格），"
            "同时在 JSON 中提供 choice_options（`text` 只写纯选项正文，不要带 `A.` 或多余 `**`）与 "
            "correct_options 字段，答案块写逐项干扰项剖析与可选 1~2 个追问；\n"
            "4. 若为计算题（calculation），求解具体数值/闭式解/矩阵/积分/复杂度等，"
            "设 2~4 个递进小问，不承担证明任务；若为简答题（short_answer），可为名词解释、"
            "唯一填空或条目要点；若为论述题（essay），围绕论题/案例展开多视角分析并给参考思路+"
            "评分维度；若为代码题（code），涵盖写代码/读代码/改错并给可运行参考实现；"
            "若为推导题（proof），条件与量词完整并给分步推理链与引理；"
            "若为费曼反问（feynman），提出需用自己的话向外行讲清的核心概念/机制，"
            "答案块给评分维度与参考讲解骨架；若为综合题（synthesis），跨章节或跨学科综合构造/对比；\n"
            "5. 同步生成思考提示（hint_md）：给出 2~3 条循序渐进的思考提示（Markdown 列表），"
            "只点拨切入角度、关键概念/定理或易错陷阱，严禁直接剧透最终答案或正确选项字母；\n"
            "6. Markdown 公式规范：涉及公式时行内用 $...$，独立公式用 $$...$$，"
            "非公式场景的金额请用「美元/元」或转义 `\\$`；\n"
            f"{interactive_rule}"
            "严格只返回 JSON 对象：\n"
            '{"title": "精炼题目标题", "knowledge_points": ["知识点1"], '
            '"source_mode": "rag|llm|hybrid", "source_citations": ["出处1"], '
            '"sub_question_count": 3, "stem_md": "完整题干 Markdown（含各小问）", '
            '"hint_md": "- 提示1：切入思路（不剧透答案）\\n- 提示2：关键概念或易错点", '
            '"answer_md": "完整分步标准解答与核验 Markdown", '
            '"choice_options": [{"key": "A", "text": "..."}], "correct_options": ["A"], '
            '"interactive_html": ""}'
        )
        user_prompt = (
            f"课程：《{course['title']}》 · 第 {detail['chapter_number']} 章《{detail['title']}》\n"
            f"计划标题：{slot['title']}\n"
            f"目标知识点：{', '.join(slot['knowledge_points'])}\n"
            f"来源倾向：{slot['source_mode']}\n"
            f"小问梯度规划：{slot['sub_plan']}\n"
            f"出题方向补充：{direction.strip() or '无'}\n"
            f"已有题目（禁止重复）：{', '.join(prior_titles) or '无'}\n\n"
            f"本章核心内容：\n{chapter_context[:2600]}\n\n"
            f"教材 RAG 参考：\n{rag_context[:2200]}"
        )
        raw = await llm.complete(
            [LLMMessage("system", sys_prompt), LLMMessage("user", user_prompt)],
            temperature=0.35,
        )
        parsed = extract_json_payload(raw)
        if not isinstance(parsed, dict) or any(
            not isinstance(parsed.get(k), str) or not parsed[k].strip()
            for k in ("stem_md", "answer_md")
        ):
            raise ValueError("模型未返回完整题干和答案")
        stem_md = sanitize_markdown_content(parsed["stem_md"])
        answer_md = sanitize_markdown_content(parsed["answer_md"])
        raw_hint = parsed.get("hint_md")
        hint_md = (
            sanitize_markdown_content(raw_hint.strip())
            if isinstance(raw_hint, str) and raw_hint.strip()
            else ""
        )
        inter_html = str(parsed.get("interactive_html") or "").strip()
        if qtype == "interactive" and not inter_html:
            raise ValueError("模型未返回交互题所需的 HTML")

        kps = parsed.get("knowledge_points")
        kp_list = (
            [str(k).strip() for k in kps if str(k).strip()][:5]
            if isinstance(kps, list) and kps
            else slot["knowledge_points"]
        )
        cites = parsed.get("source_citations")
        cite_list = (
            [str(c).strip() for c in cites if str(c).strip()][:4]
            if isinstance(cites, list)
            else []
        )
        src_mode = str(parsed.get("source_mode") or slot["source_mode"]).lower()
        if src_mode not in {"rag", "llm", "hybrid"}:
            src_mode = slot["source_mode"]

        try:
            sub_cnt = max(1, int(parsed.get("sub_question_count", 2)))
        except (TypeError, ValueError):
            sub_cnt = 2

        choice_data = (
            extract_choice_data(
                stem_md,
                answer_md,
                raw_options=parsed.get("choice_options"),
                raw_correct=parsed.get("correct_options"),
            )
            if qtype == "choice"
            else None
        )

        return {
            "title": str(parsed.get("title") or slot["title"]).strip()[:60],
            "knowledge_points": kp_list,
            "source_mode": src_mode,
            "source_citations": cite_list,
            "sub_question_count": sub_cnt,
            "stem_md": stem_md,
            "hint_md": hint_md,
            "answer_md": answer_md,
            "interactive_html": inter_html,
            "choice_data": choice_data if choice_data and choice_data.get("options") else None,
        }

    async def _verify_question_batch(
        self, llm: BaseLLMProvider, batch: list[dict[str, Any]]
    ) -> int:
        """Verify numerical accuracy & logical soundness of a batch of questions."""
        if not batch:
            return 0
        summary_items = [_review_input(q) for q in batch]

        sys_prompt = (
            "你是严谨的全学科习题审校专家。请逐题核验每道题的事实与概念准确性、逻辑严密性、"
            "选项正确性及各小问衔接（若为理工/量化题须逐项验算数值与符号一致性；"
            "若为人文/社科题须核查案例、理论归属与论证自洽性）。\n"
            "若某题完全正确，返回 ok: true 且 fixed_stem_md / fixed_answer_md 留空字符串；\n"
            "若发现计算/事实错误、条件缺失或自相矛盾，返回 ok: false 并给出修正后的完整 "
            "fixed_stem_md 和/或 fixed_answer_md。\n"
            "严格只返回 JSON 数组：\n"
            '[{"id": "题目id", "ok": true, "note": "核验结论简述", '
            '"fixed_stem_md": "", "fixed_answer_md": ""}]'
        )
        fixed_count = 0
        results_by_id: dict[str, dict[str, Any]] = {}
        try:
            raw = await llm.complete(
                [
                    LLMMessage("system", sys_prompt),
                    LLMMessage("user", json.dumps(summary_items, ensure_ascii=False)),
                ],
                temperature=0.1,
            )
            parsed = extract_json_payload(raw)
            if isinstance(parsed, list):
                for item in parsed:
                    if isinstance(item, dict) and isinstance(item.get("id"), str):
                        key = item["id"]
                        results_by_id[key] = {} if key in results_by_id else item
        except Exception:
            results_by_id = {}

        now = datetime.now(UTC).isoformat()
        for q in batch:
            verdict = results_by_id.get(q["id"], {})
            ok = verdict.get("ok")
            with self.db.session() as conn:
                conn.execute("BEGIN IMMEDIATE")
                row = conn.execute("SELECT * FROM question_units WHERE id=?", (q["id"],)).fetchone()
                if not row:
                    continue
                latest = self._format_row(row)
                if _review_input(latest) != _review_input(q):
                    continue  # A user edited the problem while the reviewer was running.
                blocks = latest["blocks"]
                modified = False
                fixes = {"stem": verdict.get("fixed_stem_md"),
                         "answer": verdict.get("fixed_answer_md")}
                passed = ok is True and all(
                    v is None or (isinstance(v, str) and not v.strip()) for v in fixes.values()
                )
                checks = ["format_sanitized"]
                note = "未获得有效审校结论，待复核"
                if passed or ok is False:
                    checks.append("numerical_logic_review")
                if passed:
                    note = verdict.get("note") or "已通过自动事实与逻辑核验"
                elif ok is False:
                    for b in blocks:
                        raw_fix = fixes.get(b.get("type"))
                        if isinstance(raw_fix, str) and raw_fix.strip():
                            fix = sanitize_markdown_content(raw_fix.strip())
                            if fix and fix != b["content"]:
                                b["content"] = fix
                                modified = True
                    fixed_count += int(modified)
                    note = "已自动修正，待复核" if modified else "审校未通过，待修正"
                    if verdict.get("note"):
                        note += " · " + str(verdict["note"])
                review_obj = {
                    "verified": passed, "auto_fixed": modified, "checks": checks,
                    "notes": note, "verified_at": now if passed else None,
                }
                extra_meta = dict(latest.get("extra_meta") or {})
                if modified:
                    self._sync_meta_after_content_edit(
                        extra_meta, str(latest.get("question_type") or ""), blocks
                    )
                conn.execute(
                    "UPDATE question_units SET blocks_json = ?, extra_meta_json = ?, "
                    "review_json = ?, updated_at = ? WHERE id = ?",
                    (
                        json.dumps(blocks, ensure_ascii=False),
                        json.dumps(extra_meta, ensure_ascii=False),
                        json.dumps(review_obj, ensure_ascii=False),
                        now, q["id"],
                    ),
                )
            self._sync_question_disk(q["id"])
        return fixed_count

    # ---------- Practice Answering, AI Grading/Evaluation & Feynman Questioning ----------

    def _save_extra_meta(
        self, question_id: str, change: Callable[[dict[str, Any]], None],
    ) -> dict[str, Any] | None:
        # Serialize the commit and disk snapshot. Never hold this lock during AI or OCR.
        with self._practice_lock:
            with self.db.session() as conn:
                conn.execute("BEGIN IMMEDIATE")
                row = conn.execute(
                    "SELECT * FROM question_units WHERE id=?", (question_id,)
                ).fetchone()
                if row is None:
                    return None
                item = self._format_row(row)
                change(item)
                now = datetime.now(UTC).isoformat()
                meta = item["extra_meta"]
                meta.setdefault("practice", {})["updated_at"] = now
                conn.execute(
                    "UPDATE question_units SET extra_meta_json=?, answer_revealed=?, "
                    "updated_at=? WHERE id=?",
                    (json.dumps(meta, ensure_ascii=False), item["answer_revealed"],
                     now, question_id),
                )
            self._sync_question_disk(question_id)
            return self.get_question(question_id)

    def save_practice_state(
        self,
        question_id: str,
        *,
        user_answer: str | None = None,
        choice_selected: list[str] | None = None,
        choice_checked: bool | None = None,
        choice_sub_index: int | None = None,
        expected_answer: str | None = None,
        expected_selected: list[str] | None = None,
    ) -> dict[str, Any] | None:
        def save(item: dict[str, Any]) -> None:
            meta = item["extra_meta"]
            practice = meta.setdefault("practice", {})
            saved = practice.get("user_answer", "")
            if user_answer is not None and user_answer != saved:
                if expected_answer is not None and expected_answer != saved:
                    raise PracticeConflict()
                practice["user_answer"] = user_answer
                practice.pop("ai_feedback", None)
            if choice_selected is None and choice_checked is None:
                return

            cd = meta.get("choice_data") or {}
            subs = cd.get("sub_questions") or ([cd] if cd.get("options") else [])
            idx = choice_sub_index if choice_sub_index is not None else 0
            if not 0 <= idx < len(subs):
                raise ValueError(f"无效的小问索引：{idx}（本题共 {len(subs)} 道小题）")
            target = subs[idx]
            entry = practice.setdefault("choice_sub_answers", {}).setdefault(str(idx), {})
            if expected_selected is not None:
                fallback = practice.get("choice_selected", []) if idx == 0 else []
                if expected_selected != entry.get("selected", fallback):
                    raise PracticeConflict()
            if choice_selected is not None:
                selected = sorted({key.strip().upper() for key in choice_selected})
                allowed = {opt["key"] for opt in target["options"]}
                if not allowed.issuperset(selected) or (
                    len(selected) > 1 and not target.get("multi")
                ):
                    raise ValueError("所选答案不符合当前小问的选项范围")
                entry.update(selected=selected, checked=False, correct=None)
            if choice_checked is not None:
                correct = sorted(target.get("correct_options") or [])
                entry["checked"] = choice_checked
                entry["correct"] = (
                    bool(correct and entry.get("selected") == correct) if choice_checked else None
                )
            if idx == 0:
                for key in ("selected", "checked", "correct"):
                    practice["choice_" + key] = entry.get(key)

        return self._save_extra_meta(question_id, save)

    def upload_proof_image(
        self, question_id: str, filename: str, raw_bytes: bytes
    ) -> dict[str, Any] | None:
        if len(raw_bytes) > 8 * 1024 * 1024:
            raise ValueError("单张推导图片不能超过 8MB")
        formats = {"PNG": ".png", "JPEG": ".jpg", "GIF": ".gif", "WEBP": ".webp"}
        try:
            with Image.open(BytesIO(raw_bytes), formats=list(formats)) as image:
                if image.width * image.height > 25_000_000:
                    raise ValueError("图片像素过多，请缩小后上传")
                ext = formats[image.format]
                image.load()
        except (OSError, SyntaxError, Image.DecompressionBombError) as exc:
            raise ValueError("请上传有效的 PNG、JPEG、GIF 或 WebP 图片") from exc
        safe_name = f"proof_{uuid.uuid4().hex[:10]}{ext}"
        img_dir = self.question_dir(question_id) / "proof_images"
        def add(item: dict[str, Any]) -> None:
            practice = item["extra_meta"].setdefault("practice", {})
            img_dir.mkdir(parents=True, exist_ok=True)
            (img_dir / safe_name).write_bytes(raw_bytes)
            practice.setdefault("proof_images", []).append({
                "filename": safe_name, "ocr_latex": "",
                "uploaded_at": datetime.now(UTC).isoformat(),
            })
            practice.pop("ai_feedback", None)

        return self._save_extra_meta(question_id, add)

    def get_proof_image_path(self, question_id: str, filename: str) -> Path | None:
        safe = Path(filename).name
        if not safe or safe != filename:
            return None
        cand = self.question_dir(question_id) / "proof_images" / safe
        return cand if cand.is_file() else None

    def delete_proof_image(self, question_id: str, filename: str) -> dict[str, Any] | None:
        path = self.get_proof_image_path(question_id, filename)

        def remove(item: dict[str, Any]) -> None:
            practice = item["extra_meta"].setdefault("practice", {})
            images = practice.get("proof_images", [])
            practice["proof_images"] = [img for img in images if img["filename"] != filename]
            practice.pop("ai_feedback", None)

        result = self._save_extra_meta(question_id, remove)
        if result and path:
            path.unlink(missing_ok=True)
        return result

    async def evaluate_practice_answer(
        self,
        question_id: str,
        settings: AppSettings,
        *,
        user_answer: str = "",
        expected_answer: str | None = None,
        llm_override: BaseLLMProvider | None = None,
    ) -> dict[str, Any] | None:
        """Evaluate user's answer using the dedicated Practice Model (`role="practice"`)."""
        q = self.get_question(question_id)
        if q is None:
            return None
        qtype = normalize_question_type(q.get("question_type"))
        if qtype not in {"calculation", "short_answer", "essay", "proof", "synthesis"}:
            raise ValueError(f"当前题型「{qtype}」暂不使用 AI 评价接口")

        extra_meta = dict(q.get("extra_meta") or {})
        practice = dict(extra_meta.get("practice") or {})
        initial_saved_answer = practice.get("user_answer")
        if expected_answer is not None and expected_answer != (initial_saved_answer or ""):
            raise PracticeConflict()
        answer_text = user_answer.strip()

        stem_md = next((b["content"] for b in q["blocks"] if b.get("type") == "stem"), "")
        ref_answer_md = next((b["content"] for b in q["blocks"] if b.get("type") == "answer"), "")
        llm = llm_override or resolve_llm_provider(settings, role="practice")

        # For proof questions: OCR any uploaded images without LaTeX yet
        proof_latex_parts: list[str] = []
        newly_ocred_by_file: dict[str, str] = {}
        if qtype == "proof":
            imgs = [dict(it) for it in (practice.get("proof_images") or [])]
            for it in imgs:
                fname = str(it.get("filename") or "")
                existing_ocr = str(it.get("ocr_latex") or "").strip()
                if existing_ocr:
                    proof_latex_parts.append(existing_ocr)
                    continue
                img_path = self.get_proof_image_path(question_id, fname)
                if img_path is None:
                    continue
                mime = mimetypes.guess_type(img_path.name)[0] or "image/png"
                b64 = base64.b64encode(img_path.read_bytes()).decode("ascii")
                data_url = f"data:{mime};base64,{b64}"
                ocr_sys = (
                    "你是严谨的手写推导与演算识别器。请将图片中的推导步骤完整识别为干净的 "
                    "Markdown + LaTeX（行内用 $...$，独立公式用 $$...$$），忠实还原作者原意，"
                    "不要擅自替作者补错或改错，只返回识别后的推导文本。"
                )
                ocr_raw = await llm.complete_multimodal(
                    ocr_sys,
                    "请将这张推导解答图片完整识别为 Markdown + LaTeX。",
                    [data_url],
                    temperature=0.1,
                )
                recognized = sanitize_markdown_content(ocr_raw.strip())
                if fname:
                    newly_ocred_by_file[fname] = recognized
                if recognized:
                    proof_latex_parts.append(recognized)

        if not answer_text and not proof_latex_parts:
            raise ValueError("请先输入你的作答内容（推导题也可上传解答图片）后再提交评价")

        combined_user_answer = answer_text
        if proof_latex_parts:
            ocr_joined = "\n\n".join(
                f"### 上传图片 {i + 1} 识别结果\n{txt}" for i, txt in enumerate(proof_latex_parts)
            )
            combined_user_answer = (
                f"{answer_text}\n\n{ocr_joined}".strip() if answer_text else ocr_joined
            )

        if qtype == "calculation":
            sys_prompt = (
                "你是精准的计算题评分助手。用户只输入了最终计算结果"
                "（支持纯数字或 LaTeX 等价表达）。"
                "请直接比对用户结果与标准答案的数值/代数等价性（等价形式均判对）。\n"
                "严格只返回 JSON 对象：\n"
                '{"score": 0到100整数, "is_correct": true或false, '
                '"summary": "简明比对结论（指出各小问对错与差异）"}'
            )
            mode = "score"
        elif qtype == "short_answer":
            sys_prompt = (
                "你是简答题评分助手。请对照参考答案给用户作答打分，并明确点出答对了哪些要点、"
                "缺失了哪些要点。\n"
                "严格只返回 JSON 对象：\n"
                '{"score": 0到100整数, "matched_points": ["答对要点1"], '
                '"missing_points": ["缺失要点1"], "summary": "简短总评"}'
            )
            mode = "score"
        elif qtype == "essay":
            sys_prompt = (
                "你是论述题评阅助手。本题不打分，请客观简短地指出用户论述的优点与不足，"
                "帮助用户对照参考思路查漏补缺。\n"
                "严格只返回 JSON 对象：\n"
                '{"strengths": ["优点1"], "weaknesses": ["不足或可深化点1"], '
                '"summary": "简短综合评语"}'
            )
            mode = "essay"
        elif qtype == "proof":
            sys_prompt = (
                "你是严谨的推导与证明评阅助手。请检查用户的逻辑链条、条件使用与关键引理是否严密，"
                "指出推导亮点与逻辑漏洞或跳步处（不打分）。\n"
                "严格只返回 JSON 对象：\n"
                '{"strengths": ["严密之处/亮点1"], "weaknesses": ["漏洞/跳步/待补全处1"], '
                '"summary": "简短综合评价"}'
            )
            mode = "soft"
        else:  # synthesis
            sys_prompt = (
                "你是跨章节综合题评阅助手。本题进行软评价（不打分），请直接给出评语、优点和不足。\n"
                "严格只返回 JSON 对象：\n"
                '{"strengths": ["优点1"], "weaknesses": ["不足1"], "summary": "简短综合评语"}'
            )
            mode = "soft"

        ctx_tokens = int(getattr(llm, "context_length", 128000) or 128000)
        budget_scale = max(1.0, min(4.0, ctx_tokens / 32000.0))
        stem_limit = int(3500 * budget_scale)
        ref_limit = int(3500 * budget_scale)
        ans_limit = int(4000 * budget_scale)

        truncated_parts: list[str] = []
        stem_excerpt = stem_md
        if len(stem_md) > stem_limit:
            stem_excerpt = stem_md[:stem_limit] + "\n...[题干过长已截断]"
            truncated_parts.append("题干")
        ref_excerpt = ref_answer_md
        if len(ref_answer_md) > ref_limit:
            ref_excerpt = ref_answer_md[:ref_limit] + "\n...[参考答案过长已截断]"
            truncated_parts.append("参考答案")
        ans_excerpt = combined_user_answer
        if len(combined_user_answer) > ans_limit:
            ans_excerpt = combined_user_answer[:ans_limit] + "\n...[用户作答过长已截断]"
            truncated_parts.append("用户作答/推导")

        user_prompt = (
            f"题目标题：{q['title']}\n\n"
            f"【题干】\n{stem_excerpt}\n\n"
            f"【参考答案与评分维度】\n{ref_excerpt}\n\n"
            f"【用户作答】\n{ans_excerpt}"
        )
        raw = await llm.complete(
            [LLMMessage("system", sys_prompt), LLMMessage("user", user_prompt)],
            temperature=0.2,
        )
        try:
            parsed = extract_json_payload(raw)
            if not isinstance(parsed, dict):
                raise ValueError("not dict")
        except Exception as exc:
            if mode == "score":
                raise ValueError("AI 评分返回格式异常，未记录分数，请重试") from exc
            parsed = {"summary": raw.strip()[:1200]}

        now = datetime.now(UTC).isoformat()
        feedback: dict[str, Any] = {
            "mode": mode,
            **(
                {
                    "truncated": True,
                    "truncation_notice": (
                        f"以下内容超出长度上限，已截断后参与评价：{'、'.join(truncated_parts)}。"
                        "建议精简或分段核对关键步骤。"
                    ),
                }
                if truncated_parts
                else {}
            ),
            "summary": str(parsed.get("summary") or "").strip() or "已完成评价。",
            "updated_at": now,
        }
        if mode == "score":
            feedback["score"] = _score(parsed.get("score"))
            feedback["max_score"] = 100
            if "is_correct" in parsed:
                if not isinstance(parsed["is_correct"], bool):
                    raise ValueError("AI 判题结果必须为布尔值，请重试")
                feedback["is_correct"] = parsed["is_correct"]
            if isinstance(parsed.get("matched_points"), list):
                feedback["matched_points"] = [
                    str(x).strip() for x in parsed["matched_points"] if str(x).strip()
                ][:8]
            if isinstance(parsed.get("missing_points"), list):
                feedback["missing_points"] = [
                    str(x).strip() for x in parsed["missing_points"] if str(x).strip()
                ][:8]
        else:
            if isinstance(parsed.get("strengths"), list):
                feedback["strengths"] = [
                    str(x).strip() for x in parsed["strengths"] if str(x).strip()
                ][:6]
            if isinstance(parsed.get("weaknesses"), list):
                feedback["weaknesses"] = [
                    str(x).strip() for x in parsed["weaknesses"] if str(x).strip()
                ][:6]

        def commit(item: dict[str, Any]) -> None:
            latest = item["extra_meta"].setdefault("practice", {})
            if _review_input(item) != _review_input(q):
                raise ValueError("题目已经修改，请重新评价")
            if latest.get("ai_feedback") and latest["ai_feedback"] != practice.get("ai_feedback"):
                raise ValueError("已有更新的评价，已保留最新结果")
            files = [img["filename"] for img in latest.get("proof_images", [])]
            if files != [img["filename"] for img in practice.get("proof_images", [])]:
                raise ValueError("推导图片已变化，请重新评价")
            for img in latest.get("proof_images", []):
                if img["filename"] in newly_ocred_by_file:
                    img["ocr_latex"] = newly_ocred_by_file[img["filename"]]
            if latest.get("user_answer") not in (initial_saved_answer, user_answer):
                if expected_answer is not None:
                    raise PracticeConflict()
                feedback["stale"] = True
            else:
                latest["user_answer"] = user_answer
                if qtype == "essay":
                    item["answer_revealed"] = True
            latest["ai_feedback"] = feedback

        return self._save_extra_meta(question_id, commit)

    async def submit_feynman_turn(
        self,
        question_id: str,
        settings: AppSettings,
        *,
        explanation: str = "",
        reset: bool = False,
        expected_revision: str | None = None,
        llm_override: BaseLLMProvider | None = None,
    ) -> dict[str, Any] | None:
        """Run one round of Feynman questioning (2~5 turns) using `role="practice"`."""
        q = self.get_question(question_id)
        if q is None:
            return None
        extra_meta = dict(q.get("extra_meta") or {})
        practice = dict(extra_meta.get("practice") or {})

        def check_revision(state: dict[str, Any]) -> None:
            if expected_revision is not None and state.get("updated_at", "") != expected_revision:
                raise PracticeConflict()

        check_revision(practice)
        if reset:
            def clear(item: dict[str, Any]) -> None:
                latest = item["extra_meta"].setdefault("practice", {})
                check_revision(latest)
                latest["feynman_turns"] = []
            return self._save_extra_meta(question_id, clear)

        text = explanation.strip()
        if not text:
            raise ValueError("请先输入你的讲解内容再提交")

        turns: list[dict[str, Any]] = list(practice.get("feynman_turns") or [])
        round_idx = len(turns) + 1
        stem_md = next((b["content"] for b in q["blocks"] if b.get("type") == "stem"), "")
        ref_answer_md = next((b["content"] for b in q["blocks"] if b.get("type") == "answer"), "")

        history_lines: list[str] = []
        for t in turns:
            history_lines.append(
                f"第 {t.get('round')} 轮用户讲解：{t.get('user_explanation')}\n"
                f"AI 评分：{t.get('ai_score')} · 评价：{t.get('ai_feedback')}\n"
                f"AI 追问：{t.get('ai_followup')}"
            )
        history_str = "\n\n".join(history_lines) or "（这是第 1 轮讲解）"

        sys_prompt = (
            "你是费曼反问导师。用户正尝试用自己的话向“外行”讲清楚一个概念或机制（共 2~5 轮）。\n"
            "每一轮结束后，你必须：\n"
            "1. 给出本轮讲解的明确百分制评分（ai_score: 0~100 整数）；\n"
            "2. 给出本轮简明评价（ai_feedback：指出讲透的部分与概念含糊/跳步/类比失真之处）；\n"
            "3. 若尚未讲透且当前轮次 < 5，针对最关键的漏洞提出 1 个尖锐、具体的追问"
            "（ai_followup），completed 设为 false；若已达到第 5 轮或用户已彻底讲透，"
            "completed 设为 true 并给总结。\n"
            "严格只返回 JSON 对象：\n"
            '{"ai_score": 82, "ai_feedback": "本轮评价...", '
            '"ai_followup": "针对漏洞的下一轮追问（若已完成可留空）", "completed": false}'
        )
        user_prompt = (
            f"题目：{q['title']}\n\n"
            f"【题干】\n{stem_md[:3000]}\n\n"
            f"【评分维度与参考讲解骨架】\n{ref_answer_md[:3000]}\n\n"
            f"【历史轮次】\n{history_str}\n\n"
            f"【当前第 {round_idx} 轮用户讲解】\n{text[:3000]}"
        )
        llm = llm_override or resolve_llm_provider(settings, role="practice")
        raw = await llm.complete(
            [LLMMessage("system", sys_prompt), LLMMessage("user", user_prompt)],
            temperature=0.3,
        )
        try:
            parsed = extract_json_payload(raw)
            if not isinstance(parsed, dict):
                raise ValueError("not dict")
        except Exception as exc:
            raise ValueError("AI 费曼反问返回格式异常，请重试") from exc

        score_val = _score(parsed.get("ai_score"))
        if not isinstance(parsed.get("completed", False), bool):
            raise ValueError("费曼评价完成标识无效，请重试")
        completed = parsed.get("completed", False) or round_idx >= 5
        followup = "" if completed else str(parsed.get("ai_followup") or "").strip()

        now = datetime.now(UTC).isoformat()
        new_turn = {
            "round": round_idx,
            "user_explanation": text,
            "ai_score": score_val,
            "ai_feedback": str(parsed.get("ai_feedback") or "").strip() or "已完成本轮评价。",
            "ai_followup": followup,
            "completed": completed,
            "created_at": now,
        }

        def append_turn(item: dict[str, Any]) -> None:
            latest = item["extra_meta"].setdefault("practice", {})
            check_revision(latest)
            if latest.get("feynman_turns", []) != turns or _review_input(item) != _review_input(q):
                raise ValueError("题目或讲解轮次已变化，请重新提交")
            latest["feynman_turns"] = [*turns, new_turn]

        return self._save_extra_meta(question_id, append_turn)
