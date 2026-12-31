"""Runtime paths and environment configuration for Organon."""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path


def _default_data_root() -> Path:
    return Path.home() / ".organon" / "data"


def _resolve_static_dir() -> Path:
    meipass = getattr(sys, "_MEIPASS", None)
    if getattr(sys, "frozen", False) and meipass:
        bundled = Path(meipass) / "organon" / "static"
        if bundled.is_dir():
            return bundled
    return Path(__file__).resolve().parent / "static"


@dataclass
class AppConfig:
    data_dir: Path
    db_path: Path
    profile_dir: Path
    courses_dir: Path
    kb_dir: Path
    library_dir: Path
    questions_dir: Path
    notes_dir: Path
    private_dir: Path
    archives_dir: Path
    static_dir: Path
    host: str
    port: int

    @classmethod
    def from_env(cls, data_dir: Path | None = None) -> AppConfig:
        resolved_data = (
            Path(data_dir).expanduser().resolve()
            if data_dir is not None
            else Path(os.environ.get("ORGANON_DATA_DIR", str(_default_data_root())))
            .expanduser()
            .resolve()
        )
        return cls(
            data_dir=resolved_data,
            db_path=resolved_data / "organon.db",
            profile_dir=resolved_data / "profile",
            courses_dir=resolved_data / "courses",
            kb_dir=resolved_data / "kb",
            library_dir=resolved_data / "library",
            questions_dir=resolved_data / "questions",
            notes_dir=resolved_data / "notes",
            private_dir=resolved_data / "private",
            archives_dir=resolved_data / "archives",
            static_dir=_resolve_static_dir(),
            host=os.environ.get("ORGANON_HOST", "127.0.0.1"),
            port=int(os.environ.get("ORGANON_PORT", "8765")),
        )

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.profile_dir.mkdir(parents=True, exist_ok=True)
        self.courses_dir.mkdir(parents=True, exist_ok=True)
        self.kb_dir.mkdir(parents=True, exist_ok=True)
        self.library_dir.mkdir(parents=True, exist_ok=True)
        self.questions_dir.mkdir(parents=True, exist_ok=True)
        self.notes_dir.mkdir(parents=True, exist_ok=True)
        self.private_dir.mkdir(parents=True, exist_ok=True)
        self.archives_dir.mkdir(parents=True, exist_ok=True)


def get_env_secret(env_var: str) -> str | None:
    """Dynamically read an API key from process environment without persisting it."""
    if not env_var:
        return None
    val = os.environ.get(env_var)
    return val.strip() if val and val.strip() else None


def get_default_deepseek_model() -> str:
    return os.environ.get("DEEPSEEK_MODEL", "deepseek-chat").strip() or "deepseek-chat"
