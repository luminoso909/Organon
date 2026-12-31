"""Atomic filesystem storage with strict ASCII folder/file naming."""

from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any


class ResourceDirectoryMissingError(FileNotFoundError):
    """Raised when a tracked local folder has disappeared from disk before refresh."""


def atomic_write_text(path: Path, text: str) -> None:
    """Atomically write UTF-8 text via sibling temporary file + os.replace."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp_name, path)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


def atomic_write_json(path: Path, payload: Any) -> None:
    atomic_write_text(path, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")


def read_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8"))


def slugify(text: str, fallback: str = "item") -> str:
    """ASCII-only slug to prevent non-ASCII / CJK path issues across CLI tools."""
    cleaned = re.sub(r"[^a-z0-9-]+", "-", text.strip().lower())
    cleaned = re.sub(r"-{2,}", "-", cleaned).strip("-")
    return cleaned[:40] if cleaned else fallback


def ascii_course_folder(course_id: str) -> str:
    safe_id = re.sub(r"[^a-zA-Z0-9_-]+", "", course_id).lower()
    return f"course_{safe_id}"


def ascii_kb_folder(doc_id: str) -> str:
    safe_id = re.sub(r"[^a-zA-Z0-9_-]+", "", doc_id).lower()
    return f"kb_{safe_id}"


def ascii_question_folder(question_id: str) -> str:
    safe_id = re.sub(r"[^a-zA-Z0-9_-]+", "", question_id).lower()
    return f"q_{safe_id}"


def _safe_html_filename(filename: str) -> str:
    safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "_", Path(filename).name)
    if not safe_name.endswith(".html"):
        safe_name = f"{safe_name}.html"
    return safe_name


class CourseFS:
    """Manages isolated disk directories under <courses_dir>/course_<id>/."""

    def __init__(self, courses_dir: Path) -> None:
        self.courses_dir = courses_dir
        self.courses_dir.mkdir(parents=True, exist_ok=True)

    def course_dir(self, slug: str) -> Path:
        return self.courses_dir / slug

    def exists(self, slug: str) -> bool:
        return self.course_dir(slug).is_dir()

    def require_course_dir(self, slug: str, title: str = "") -> Path:
        root = self.course_dir(slug)
        if not root.is_dir():
            label = f"「{title}」" if title else slug
            raise ResourceDirectoryMissingError(
                f"课程{label}的本地文件夹不存在：{root}。该目录可能已被删除或移动，请先点击刷新按钮同步。"
            )
        return root

    def ensure_course_layout(self, slug: str, course_id: str, title: str) -> Path:
        root = self.course_dir(slug)
        for sub in ("chapters", "questions", "ideas"):
            (root / sub).mkdir(parents=True, exist_ok=True)
        guide_path = root / "ORGANON_WORKSPACE.md"
        if not guide_path.exists():
            atomic_write_text(
                guide_path,
                (
                    f"# Organon Course Workspace: {title}\n\n"
                    f"- Course ID: `{course_id}`\n"
                    f"- Folder Name (ASCII): `{slug}`\n\n"
                    "## Directory Layout\n"
                    "- `course.json`: course metadata, mounted KB category IDs, brief, outline.\n"
                    "- `chapters/chNN_<id>/chapter.json`: chapter blocks (hot-synced to UI).\n"
                    "- `chapters/chNN_<id>/html/*.html`: chapter-owned interactive HTML widgets.\n"
                    "- `ideas/ideas.json`: course annotations and chat excerpts.\n"
                    "- `<questions_dir>/q_<id>/question.json`: global question library "
                    "(see Settings or the task file for the configured root).\n\n"
                    "## Control Organon UI from Terminal\n"
                    "- `organon-ui open-chapter <chapter_id>`\n"
                    "- `organon-ui open-html <course_id> <filename.html>`\n"
                    "- `organon-ui highlight <chapter_id> <block_id>`\n"
                ),
            )
        return root

    def write_course_meta(self, slug: str, payload: dict[str, Any]) -> Path:
        path = self.course_dir(slug) / "course.json"
        atomic_write_json(path, payload)
        return path

    def chapter_dir_name(self, chapter_number: int, chapter_id: str) -> str:
        safe_id = re.sub(r"[^a-zA-Z0-9_-]+", "", chapter_id).lower() or "chapter"
        return f"ch{chapter_number:02d}_{safe_id}"

    def chapter_dir(self, slug: str, chapter_number: int, chapter_id: str) -> Path:
        return self.course_dir(slug) / "chapters" / self.chapter_dir_name(
            chapter_number, chapter_id
        )

    def chapter_filename(self, chapter_number: int, _title: str, chapter_id: str) -> str:
        safe_id = re.sub(r"[^a-zA-Z0-9_-]+", "", chapter_id).lower() or "chapter"
        return f"ch{chapter_number:02d}_{safe_id}.json"

    def find_chapter_dir(self, slug: str, chapter_id: str) -> Path | None:
        chapters_dir = self.course_dir(slug) / "chapters"
        if not chapters_dir.exists():
            return None
        safe_id = re.sub(r"[^a-zA-Z0-9_-]+", "", chapter_id).lower()
        for sub in sorted(chapters_dir.iterdir()):
            if not sub.is_dir():
                continue
            if safe_id and sub.name.lower().endswith(f"_{safe_id}"):
                return sub
            meta = read_json(sub / "chapter.json")
            if isinstance(meta, dict) and meta.get("id") == chapter_id:
                return sub
        return None

    def find_chapter_file(self, slug: str, chapter_id: str) -> Path | None:
        chapters_dir = self.course_dir(slug) / "chapters"
        if not chapters_dir.exists():
            return None
        # 1. New nested per-chapter folder: chapters/chNN_<id>/chapter.json
        cdir = self.find_chapter_dir(slug, chapter_id)
        if cdir is not None and (cdir / "chapter.json").is_file():
            return cdir / "chapter.json"
        # 2. Legacy flat JSON: chapters/chNN_<id>.json
        for path in sorted(chapters_dir.glob("*.json")):
            data = read_json(path)
            if isinstance(data, dict) and data.get("id") == chapter_id:
                return path
        return None

    def delete_chapter_artifacts(
        self, slug: str, chapter_number: int, chapter_id: str
    ) -> None:
        """Completely remove a chapter's disk directory, legacy JSON, and chapter HTMLs."""
        cdir = self.course_dir(slug)
        chapters_dir = cdir / "chapters"
        if chapters_dir.is_dir():
            candidates: set[Path] = {self.chapter_dir(slug, chapter_number, chapter_id)}
            found_dir = self.find_chapter_dir(slug, chapter_id)
            if found_dir is not None:
                candidates.add(found_dir)
            safe_id = re.sub(r"[^a-zA-Z0-9_-]+", "", chapter_id).lower()
            for sub in list(chapters_dir.iterdir()):
                if sub.is_dir():
                    if safe_id and (
                        sub.name.lower() == safe_id
                        or sub.name.lower().endswith(f"_{safe_id}")
                    ):
                        candidates.add(sub)
                elif sub.is_file() and sub.suffix == ".json":
                    data = read_json(sub)
                    if isinstance(data, dict) and data.get("id") == chapter_id:
                        sub.unlink(missing_ok=True)
            for target_dir in candidates:
                if target_dir.is_dir() and target_dir.parent == chapters_dir:
                    shutil.rmtree(target_dir, ignore_errors=True)

        # Clean up any legacy root-level html/ files belonging to this chapter number
        legacy_html_dir = cdir / "html"
        if legacy_html_dir.is_dir() and chapter_number > 0:
            prefix = f"ch{chapter_number:02d}_"
            for hf in list(legacy_html_dir.glob(f"{prefix}*.html")):
                hf.unlink(missing_ok=True)

    def write_chapter(self, slug: str, chapter_payload: dict[str, Any]) -> Path:
        chapter_id = str(chapter_payload["id"])
        chapter_number = int(chapter_payload.get("chapter_number", 0))
        existing = self.find_chapter_file(slug, chapter_id)
        target_dir = self.chapter_dir(slug, chapter_number, chapter_id)
        target = target_dir / "chapter.json"
        atomic_write_json(target, chapter_payload)
        if existing is not None and existing != target and existing.exists():
            existing.unlink(missing_ok=True)
        return target

    def write_ideas(self, slug: str, ideas: list[dict[str, Any]]) -> Path:
        path = self.course_dir(slug) / "ideas" / "ideas.json"
        atomic_write_json(path, ideas)
        return path

    def write_question(self, slug: str, question_payload: dict[str, Any]) -> Path:
        q_folder = ascii_question_folder(str(question_payload["id"]))
        path = self.course_dir(slug) / "questions" / q_folder / "question.json"
        atomic_write_json(path, question_payload)
        return path

    def _cleanup_empty_root_html_dir(self, slug: str) -> None:
        root_html = self.course_dir(slug) / "html"
        if root_html.is_dir():
            try:
                entries = list(root_html.iterdir())
                if all(p.name == ".DS_Store" for p in entries):
                    for p in entries:
                        p.unlink(missing_ok=True)
                    root_html.rmdir()
            except OSError:
                pass

    def write_chapter_html(
        self,
        slug: str,
        chapter_number: int,
        chapter_id: str,
        filename: str,
        html_content: str,
    ) -> Path:
        """Write interactive HTML strictly into chapters/chNN_<id>/html/<filename>."""
        safe_name = _safe_html_filename(filename)
        target = self.chapter_dir(slug, chapter_number, chapter_id) / "html" / safe_name
        atomic_write_text(target, html_content)
        return target

    def write_html(self, slug: str, filename: str, html_content: str) -> Path:
        """Write standalone course-level HTML (for legacy/custom non-chapter files)."""
        safe_name = _safe_html_filename(filename)
        path = self.course_dir(slug) / "html" / safe_name
        atomic_write_text(path, html_content)
        return path

    def resolve_html_path(
        self,
        slug: str,
        filename: str,
        chapter_number: int | None = None,
        chapter_id: str | None = None,
        migrate_if_legacy: bool = True,
    ) -> Path | None:
        """Locate an HTML file, auto-migrating chapter HTML from course root into chapter dir."""
        safe_name = _safe_html_filename(filename)

        if chapter_id:
            cdir = (
                self.chapter_dir(slug, chapter_number, chapter_id)
                if chapter_number is not None else self.find_chapter_dir(slug, chapter_id)
            )
            if cdir:
                target = cdir / "html" / safe_name
                if target.is_file():
                    return target
        legacy = self.course_dir(slug) / "html" / safe_name
        if chapter_id:
            if migrate_if_legacy and chapter_number is not None and legacy.is_file():
                target = self.write_chapter_html(
                    slug, chapter_number, chapter_id, safe_name, legacy.read_text(encoding="utf-8")
                )
                legacy.unlink(missing_ok=True)
                self._cleanup_empty_root_html_dir(slug)
                return target
            return None

        # Old links without chapter_id are safe only when the file is unambiguous.
        matches = list((self.course_dir(slug) / "chapters").glob(f"*/html/{safe_name}"))
        if not matches and legacy.is_file():
            return legacy
        return matches[0] if len(matches) == 1 else None

    def delete_html(
        self, slug: str, filename: str, *, chapter_id: str, chapter_number: int
    ) -> None:
        folder = self.chapter_dir(slug, chapter_number, chapter_id) / "html"
        (folder / _safe_html_filename(filename)).unlink(missing_ok=True)

    def list_html_files(self, slug: str) -> list[str]:
        found: set[str] = set()
        chapters_dir = self.course_dir(slug) / "chapters"
        if chapters_dir.is_dir():
            for p in chapters_dir.glob("*/html/*.html"):
                if p.is_file():
                    found.add(p.name)
        html_dir = self.course_dir(slug) / "html"
        if html_dir.is_dir():
            for p in html_dir.glob("*.html"):
                if p.is_file():
                    found.add(p.name)
        return sorted(found)

    def read_html(
        self,
        slug: str,
        filename: str,
        chapter_number: int | None = None,
        chapter_id: str | None = None,
    ) -> str | None:
        path = self.resolve_html_path(
            slug,
            filename,
            chapter_number=chapter_number,
            chapter_id=chapter_id,
            migrate_if_legacy=True,
        )
        if path is None or not path.is_file():
            return None
        return path.read_text(encoding="utf-8")
