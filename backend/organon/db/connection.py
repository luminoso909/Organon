"""SQLite database connection management (WAL + FTS5 + sqlite-vec)."""

from __future__ import annotations

import logging
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

logger = logging.getLogger(__name__)


class Database:
    """Lightweight SQLite wrapper with sqlite-vec support and thread-safe per-call connections."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.vec_available = False
        self.vec_error: str | None = None

    def _load_vec(self, conn: sqlite3.Connection) -> bool:
        try:
            import sqlite_vec

            conn.enable_load_extension(True)
            sqlite_vec.load(conn)
            conn.enable_load_extension(False)
            return True
        except Exception as exc:  # pragma: no cover - environment dependent
            self.vec_error = str(exc)
            logger.warning("sqlite-vec extension unavailable, falling back to FTS5 only: %s", exc)
            return False

    def connect(self) -> sqlite3.Connection:
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        loaded = self._load_vec(conn)
        self.vec_available = loaded
        return conn

    @contextmanager
    def session(self) -> Iterator[sqlite3.Connection]:
        conn = self.connect()
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
