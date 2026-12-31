"""Global Knowledge Base ingestion, category management, and FTS5 + sqlite-vec RRF retrieval."""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import struct
import threading
import uuid
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, BinaryIO

from organon.db.connection import Database
from organon.db.schema import ensure_vec_table
from organon.kb.chunker import chunk_parsed_document
from organon.kb.embedder import BaseEmbedder, build_embedder
from organon.kb.parser import (
    _PDF_LOCK,
    MinerUDocumentParser,
    ParsedDocument,
    ParsedPage,
    PostParseAuditHook,
    TOCItem,
    default_parser_registry,
    is_likely_scanned_pdf,
)
from organon.models.settings import EmbeddingConfig
from organon.storage.course_fs import (
    ResourceDirectoryMissingError,
    ascii_kb_folder,
    atomic_write_json,
    atomic_write_text,
    read_json,
)

SUPPORTED_KB_EXTS: frozenset[str] = frozenset(
    {".pdf", ".md", ".markdown", ".txt", ".epub", ".azw3", ".mobi"}
)


_PAGE_MARKER_RE = re.compile(r"(?:^|\n)<!--\s*page:\s*(\d+)\s*-->\s*\n?")


def _extract_pdf_title_fast(pdf_path: Path) -> str:
    if pdf_path.suffix.lower() != ".pdf":
        return ""
    try:
        import pymupdf

        with _PDF_LOCK, pymupdf.open(str(pdf_path)) as pdf:
            raw = str((pdf.metadata or {}).get("title") or "").strip()
            if raw and raw.lower() not in {"original", "untitled", "document"}:
                return raw[:120]
    except Exception:
        pass
    return ""


def _infer_title_from_artifacts(
    source_file: Path,
    toc_dicts: list[dict[str, Any]],
    markdown: str,
    title_override: str | None = None,
) -> str:
    if title_override and title_override.strip() and title_override.strip().lower() != "original":
        return title_override.strip()[:120]
    if source_file.stem.strip() and source_file.stem.strip().lower() != "original":
        return source_file.stem.strip()[:120]
    pdf_title = _extract_pdf_title_fast(source_file)
    if pdf_title:
        return pdf_title
    for item in toc_dicts:
        t = str(item.get("title") or "").strip()
        if t and len(t) >= 2 and t.lower() not in {"contents", "目录", "封面", "cover"}:
            return t[:120]
    for line in markdown.splitlines()[:40]:
        s = line.strip()
        if not s or s.startswith("<!--"):
            continue
        if s.startswith("#"):
            cand = s.lstrip("#").strip()
            if cand and cand.lower() != "original":
                return cand[:120]
        elif len(s) >= 4:
            return s[:60]
    return source_file.parent.name or source_file.stem


def _reconstruct_parsed_from_cache(
    parsed_md_path: Path,
    toc_json_path: Path,
    source_file: Path,
    title_override: str | None = None,
) -> ParsedDocument | None:
    """Fast path: rebuild ParsedDocument from cached parsed.md + toc.json without re-parsing PDF."""
    if not parsed_md_path.is_file():
        return None
    try:
        markdown = parsed_md_path.read_text(encoding="utf-8")
    except OSError:
        return None
    if not markdown.strip():
        return None

    toc_dicts: list[dict[str, Any]] = []
    if toc_json_path.is_file():
        try:
            raw_toc = read_json(toc_json_path)
            if isinstance(raw_toc, list):
                toc_dicts = [x for x in raw_toc if isinstance(x, dict)]
        except (OSError, ValueError):
            toc_dicts = []

    toc_items: list[TOCItem] = []
    for item in toc_dicts:
        try:
            toc_items.append(
                TOCItem(
                    level=max(1, int(item.get("level", 1))),
                    title=str(item.get("title", "")).strip(),
                    page=max(1, int(item.get("page", 1))),
                )
            )
        except (TypeError, ValueError):
            continue

    pages: list[ParsedPage] = []
    matches = list(_PAGE_MARKER_RE.finditer(markdown))
    if matches:
        for i, m in enumerate(matches):
            pno = max(1, int(m.group(1)))
            start = m.end()
            end = matches[i + 1].start() if i + 1 < len(matches) else len(markdown)
            body = markdown[start:end].strip()
            if body:
                pages.append(ParsedPage(page_number=pno, markdown=body))
    if not pages:
        pages = [ParsedPage(page_number=1, markdown=markdown.strip())]

    max_page = max((p.page_number for p in pages), default=1)
    if toc_items:
        max_page = max(max_page, max(t.page for t in toc_items))

    title = _infer_title_from_artifacts(source_file, toc_dicts, markdown, title_override)
    return ParsedDocument(
        title=title,
        page_count=max_page,
        markdown=markdown,
        pages=pages,
        toc=toc_items,
        parser_type="cached",
    )


def _is_within_dir(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def _file_fingerprint(path: Path) -> str:
    try:
        st = path.stat()
        return f"{st.st_size}:{st.st_mtime_ns}"
    except OSError:
        return ""


def _is_managed_kb_folder_name(name: str) -> bool:
    return name.startswith(("kb_", "doc_")) and len(name) > 4


def _pack_f32(vec: list[float]) -> bytes:
    return struct.pack(f"{len(vec)}f", *vec)


def _build_fts_query(raw_query: str, *, require_all: bool = False) -> str:
    """Convert arbitrary user text (English/Chinese/math) into a safe FTS5 MATCH expression."""
    tokens = re.findall(r"[A-Za-z0-9_]+|[\u4e00-\u9fff]+", raw_query)
    if not tokens:
        return ""
    if require_all:
        seen_strict: set[str] = set()
        strict_parts: list[str] = []
        for tok in tokens:
            quoted = f'"{tok}"'
            if quoted not in seen_strict:
                seen_strict.add(quoted)
                strict_parts.append(quoted)
        return " AND ".join(strict_parts[:10])
    parts: list[str] = []
    for tok in tokens:
        if len(tok) > 1 and re.match(r"^[\u4e00-\u9fff]+$", tok):
            parts.append(f'"{tok}"')
            if len(tok) >= 3:
                for i in range(len(tok) - 1):
                    parts.append(f'"{tok[i : i + 2]}"')
        else:
            parts.append(f'"{tok}"')
    seen: set[str] = set()
    unique = [p for p in parts if not (p in seen or seen.add(p))]
    return " OR ".join(unique[:16])


class KBService:
    def __init__(self, db: Database, kb_dir: Path) -> None:
        self.db = db
        self._refresh_lock = threading.Lock()
        self.kb_dir = kb_dir
        self.kb_dir.mkdir(parents=True, exist_ok=True)

    # ---------- Category CRUD ----------

    def list_categories(self) -> list[dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute(
                """
                SELECT c.*, COUNT(d.id) AS doc_count
                FROM kb_categories c
                LEFT JOIN source_documents d ON d.category_id = c.id
                GROUP BY c.id
                ORDER BY c.name COLLATE NOCASE ASC
                """
            ).fetchall()
        return [
            {
                "id": r["id"],
                "name": r["name"],
                "description": r["description"],
                "doc_count": int(r["doc_count"]),
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]

    def get_category(self, category_id: str) -> dict[str, Any] | None:
        with self.db.session() as conn:
            row = conn.execute(
                """
                SELECT c.*, COUNT(d.id) AS doc_count
                FROM kb_categories c
                LEFT JOIN source_documents d ON d.category_id = c.id
                WHERE c.id = ?
                GROUP BY c.id
                """,
                (category_id,),
            ).fetchone()
        if row is None:
            return None
        return {
            "id": row["id"],
            "name": row["name"],
            "description": row["description"],
            "doc_count": int(row["doc_count"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }

    def create_category(self, name: str, description: str = "") -> dict[str, Any]:
        cleaned = name.strip()
        if not cleaned:
            raise ValueError("类别名称不能为空")
        cat_id = uuid.uuid4().hex[:12]
        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO kb_categories(id, name, description, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (cat_id, cleaned, description.strip(), now, now),
            )
        cat = self.get_category(cat_id)
        assert cat is not None
        return cat

    def update_category(
        self, category_id: str, name: str | None = None, description: str | None = None
    ) -> dict[str, Any] | None:
        existing = self.get_category(category_id)
        if existing is None:
            return None
        new_name = name.strip() if name is not None and name.strip() else existing["name"]
        new_desc = description.strip() if description is not None else existing["description"]
        now = datetime.now(UTC).isoformat()
        with self.db.session() as conn:
            conn.execute(
                "UPDATE kb_categories SET name = ?, description = ?, updated_at = ? WHERE id = ?",
                (new_name, new_desc, now, category_id),
            )
        return self.get_category(category_id)

    def delete_category(self, category_id: str) -> bool:
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT id FROM kb_categories WHERE id = ?", (category_id,)
            ).fetchone()
            if row is None:
                return False
            # Documents keep their files & embeddings, becoming uncategorized (category_id = NULL)
            conn.execute(
                "UPDATE source_documents SET category_id = NULL WHERE category_id = ?",
                (category_id,),
            )
            # Clean references inside courses.mounted_category_ids_json
            courses = conn.execute(
                "SELECT id, mounted_category_ids_json FROM courses"
            ).fetchall()
            for c in courses:
                cat_ids = json.loads(c["mounted_category_ids_json"])
                if category_id in cat_ids:
                    filtered = [cid for cid in cat_ids if cid != category_id]
                    conn.execute(
                        "UPDATE courses SET mounted_category_ids_json = ? WHERE id = ?",
                        (json.dumps(filtered, ensure_ascii=False), c["id"]),
                    )
            conn.execute("DELETE FROM kb_categories WHERE id = ?", (category_id,))
        return True

    def cache_folder(self, doc_id: str) -> Path:
        """Return the app-managed cache folder (parsed.md/toc.json/meta.json) for a document."""
        prefixed = self.kb_dir / ascii_kb_folder(doc_id)
        if prefixed.is_dir():
            return prefixed
        doc_prefixed = self.kb_dir / f"doc_{doc_id}"
        if doc_prefixed.is_dir():
            return doc_prefixed
        legacy = self.kb_dir / doc_id
        if legacy.is_dir():
            return legacy
        return prefixed

    def doc_folder(self, doc_id: str, file_path: str = "") -> Path:
        if file_path:
            parent = Path(file_path).parent
            if parent.is_dir():
                return parent
        prefixed = self.kb_dir / ascii_kb_folder(doc_id)
        if prefixed.is_dir():
            return prefixed
        legacy = self.kb_dir / doc_id
        if legacy.is_dir():
            return legacy
        return prefixed

    def require_doc_dir(self, doc_id: str) -> Path:
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT id, title, file_path FROM source_documents WHERE id = ?", (doc_id,)
            ).fetchone()
        if row is None:
            raise ResourceDirectoryMissingError(f"知识库文档 {doc_id} 不存在")
        folder = self.doc_folder(doc_id, row["file_path"])
        if not folder.is_dir():
            raise ResourceDirectoryMissingError(
                f"知识库文档「{row['title']}」的本地文件夹不存在：{folder}。"
                "该目录可能已被删除或移动，请先点击知识库刷新按钮同步。"
            )
        return folder

    def assign_document_category(
        self, doc_id: str, category_id: str | None
    ) -> dict[str, Any] | None:
        """Assign exactly one category to a document, or None to uncategorize it."""
        self.require_doc_dir(doc_id)
        with self.db.session() as conn:
            doc_row = conn.execute(
                "SELECT id FROM source_documents WHERE id = ?", (doc_id,)
            ).fetchone()
            if doc_row is None:
                return None
            if category_id is not None:
                cat_row = conn.execute(
                    "SELECT id FROM kb_categories WHERE id = ?", (category_id,)
                ).fetchone()
                if cat_row is None:
                    raise ValueError(f"Category '{category_id}' not found")
            conn.execute(
                "UPDATE source_documents SET category_id = ? WHERE id = ?",
                (category_id, doc_id),
            )
        self._sync_doc_meta(doc_id)
        return self.get_document(doc_id)

    def _sync_doc_meta(
        self, doc_id: str, source: Path | None = None, *, created: bool = False
    ) -> None:
        """Persist lightweight meta.json inside cache folder so title/category survive migration."""
        doc = self.get_document(doc_id)
        if doc is None:
            return
        folder = self.cache_folder(doc_id)
        if not folder.is_dir():
            return
        meta_path = folder / "meta.json"
        try:
            previous = read_json(meta_path) if meta_path.is_file() else {}
            if not isinstance(previous, dict):
                previous = {}
            atomic_write_json(
                meta_path,
                {
                    "id": doc["id"],
                    "title": doc["title"],
                    "category_id": doc.get("category_id"),
                    "category_name": doc.get("category_name") or "",
                    "managed_cache": created or previous.get("managed_cache") is True,
                    "original_filename": (
                        source.name if source else previous.get("original_filename", "")
                    ),
                    "source_fingerprint": (
                        _file_fingerprint(source) if source
                        else previous.get("source_fingerprint", "")
                    ),
                },
            )
        except (OSError, ValueError):
            pass

    def resolve_doc_ids_for_categories(self, category_ids: list[str] | None) -> list[str]:
        """Resolve categorized document IDs matching the given categories."""
        with self.db.session() as conn:
            if category_ids is None:
                rows = conn.execute(
                    "SELECT id FROM source_documents WHERE category_id IS NOT NULL"
                    " AND status='ready'"
                ).fetchall()
            else:
                if not category_ids:
                    return []
                placeholders = ",".join("?" for _ in category_ids)
                rows = conn.execute(
                    f"SELECT id FROM source_documents WHERE category_id IN ({placeholders})"
                    " AND status='ready'",
                    category_ids,
                ).fetchall()
        return [str(r["id"]) for r in rows]

    # ---------- Document Ingestion & Listing ----------

    async def ingest_bytes(
        self,
        filename: str,
        content: bytes | BinaryIO,
        embedding_cfg: EmbeddingConfig,
        title: str | None = None,
        parser_type: str = "pymupdf",
        category_id: str | None = None,
        audit_hook: PostParseAuditHook | None = None,
        embedder_override: BaseEmbedder | None = None,
        mineru_enabled: bool = False,
        mineru_command: str = "mineru",
    ) -> dict[str, Any]:
        if category_id is not None and self.get_category(category_id) is None:
            raise ValueError(f"Category '{category_id}' not found")

        doc_id = uuid.uuid4().hex[:12]
        doc_dir = self.kb_dir / ascii_kb_folder(doc_id)
        doc_dir.mkdir(parents=True, exist_ok=False)

        try:
            await self._index_upload(
                doc_id, doc_dir, filename, content, embedding_cfg, title, parser_type,
                category_id, audit_hook, embedder_override,
                mineru_enabled=mineru_enabled, mineru_command=mineru_command,
            )
        except BaseException:
            shutil.rmtree(doc_dir, ignore_errors=True)
            raise
        return self.get_document(doc_id) or {}

    async def _index_upload(
        self, doc_id: str, doc_dir: Path, filename: str, content: bytes | BinaryIO,
        embedding_cfg: EmbeddingConfig, title: str | None, parser_type: str,
        category_id: str | None, audit_hook: PostParseAuditHook | None,
        embedder_override: BaseEmbedder | None,
        mineru_enabled: bool = False,
        mineru_command: str = "mineru",
    ) -> None:
        suffix = Path(filename).suffix.lower() or ".pdf"
        original_path = doc_dir / f"original{suffix}"
        if isinstance(content, bytes):
            original_path.write_bytes(content)
        else:
            def copy_upload() -> None:
                with original_path.open("wb") as dest:
                    shutil.copyfileobj(content, dest, length=1024 * 1024)

            await asyncio.to_thread(copy_upload)
        if not original_path.stat().st_size:
            raise ValueError("上传文件为空")

        parser = default_parser_registry.get(parser_type)
        try:
            parsed = await asyncio.to_thread(
                parser.parse, original_path, title or Path(filename).stem
            )
        except ValueError:
            raise
        except RuntimeError as exc:
            raise ValueError("文档解析失败，请检查文件是否损坏或加密") from exc

        # Automatic MinerU OCR fallback for scanned PDFs when enabled & installed
        if (
            suffix == ".pdf"
            and mineru_enabled
            and is_likely_scanned_pdf(parsed)
            and shutil.which((mineru_command or "mineru").strip() or "mineru")
        ):
            mineru_parser = MinerUDocumentParser(command=mineru_command)
            try:
                parsed = await asyncio.to_thread(
                    mineru_parser.parse, original_path, title or Path(filename).stem
                )
            except RuntimeError:
                pass
        if audit_hook is not None:
            parsed = await audit_hook(parsed)

        toc_dicts = [asdict(item) for item in parsed.toc]
        atomic_write_text(doc_dir / "parsed.md", parsed.markdown)
        atomic_write_json(doc_dir / "toc.json", toc_dicts)
        cat_obj = self.get_category(category_id) if category_id else None
        atomic_write_json(
            doc_dir / "meta.json",
            {
                "id": doc_id,
                "title": parsed.title,
                "category_id": category_id,
                "category_name": cat_obj["name"] if cat_obj else "",
                "original_filename": filename,
                "managed_cache": True,
                "source_fingerprint": _file_fingerprint(original_path),
            },
        )

        chunks = await asyncio.to_thread(chunk_parsed_document, parsed)
        if not chunks:
            raise ValueError("未提取到可检索的文字，扫描版 PDF 请先进行 OCR 再上传")
        now = datetime.now(UTC).isoformat()

        embedder = embedder_override or build_embedder(embedding_cfg)
        vectors: list[list[float]] | None = None
        if chunks and self.db.vec_available:
            vectors = await embedder.embed([c.content for c in chunks])

        embedding_dim = len(vectors[0]) if vectors and len(vectors) == len(chunks) else 0
        embedding_model = embedder.name if embedding_dim > 0 else "fts-only"
        vec_ready = ensure_vec_table(self.db, embedding_dim) if embedding_dim > 0 else False

        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO source_documents(
                    id, title, file_path, parser_type, status, toc_json,
                    page_count, embedding_model, embedding_dim, category_id, created_at
                )
                VALUES (?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?)
                """,
                (
                    doc_id,
                    parsed.title,
                    str(original_path),
                    parsed.parser_type,
                    json.dumps(toc_dicts, ensure_ascii=False),
                    parsed.page_count,
                    embedding_model,
                    embedding_dim,
                    category_id,
                    now,
                ),
            )
            for idx, ch in enumerate(chunks):
                chunk_id = f"{doc_id}_{ch.chunk_index:04d}"
                conn.execute(
                    """
                    INSERT INTO doc_chunks(
                        id, doc_id, chunk_index, page_start, page_end,
                        heading_path, content, meta_json
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, '{}')
                    """,
                    (
                        chunk_id,
                        doc_id,
                        ch.chunk_index,
                        ch.page_start,
                        ch.page_end,
                        ch.heading_path,
                        ch.content,
                    ),
                )
                if vec_ready and vectors is not None:
                    conn.execute(
                        "INSERT OR REPLACE INTO doc_chunks_vec(chunk_id, embedding) VALUES (?, ?)",
                        (chunk_id, _pack_f32(vectors[idx])),
                    )


    def list_documents(self, category_id: str | None = None) -> list[dict[str, Any]]:
        with self.db.session() as conn:
            if category_id == "__uncategorized__":
                rows = conn.execute(
                    """
                    SELECT d.*, cat.name AS category_name, COUNT(c.id) AS chunk_count
                    FROM source_documents d
                    LEFT JOIN kb_categories cat ON cat.id = d.category_id
                    LEFT JOIN doc_chunks c ON c.doc_id = d.id
                    WHERE d.category_id IS NULL
                    GROUP BY d.id
                    ORDER BY d.created_at DESC
                    """
                ).fetchall()
            elif category_id:
                rows = conn.execute(
                    """
                    SELECT d.*, cat.name AS category_name, COUNT(c.id) AS chunk_count
                    FROM source_documents d
                    LEFT JOIN kb_categories cat ON cat.id = d.category_id
                    LEFT JOIN doc_chunks c ON c.doc_id = d.id
                    WHERE d.category_id = ?
                    GROUP BY d.id
                    ORDER BY d.created_at DESC
                    """,
                    (category_id,),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT d.*, cat.name AS category_name, COUNT(c.id) AS chunk_count
                    FROM source_documents d
                    LEFT JOIN kb_categories cat ON cat.id = d.category_id
                    LEFT JOIN doc_chunks c ON c.doc_id = d.id
                    GROUP BY d.id
                    ORDER BY d.created_at DESC
                    """
                ).fetchall()
        return [self._row_to_doc(r) for r in rows]

    def get_document(self, doc_id: str) -> dict[str, Any] | None:
        with self.db.session() as conn:
            row = conn.execute(
                """
                SELECT d.*, cat.name AS category_name, COUNT(c.id) AS chunk_count
                FROM source_documents d
                LEFT JOIN kb_categories cat ON cat.id = d.category_id
                LEFT JOIN doc_chunks c ON c.doc_id = d.id
                WHERE d.id = ?
                GROUP BY d.id
                """,
                (doc_id,),
            ).fetchone()
        return self._row_to_doc(row) if row else None

    def _remove_document_index_only(self, doc_id: str) -> bool:
        """Remove SQLite index rows for a document without deleting any user files on disk."""
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT id FROM source_documents WHERE id = ?", (doc_id,)
            ).fetchone()
            if row is None:
                return False
            if self.db.vec_available:
                has_vec = conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE name = 'doc_chunks_vec'"
                ).fetchone()
                if has_vec:
                    conn.execute(
                        """
                        DELETE FROM doc_chunks_vec
                        WHERE chunk_id IN (SELECT id FROM doc_chunks WHERE doc_id = ?)
                        """,
                        (doc_id,),
                    )
            conn.execute("DELETE FROM source_documents WHERE id = ?", (doc_id,))
        return True

    def delete_document(self, doc_id: str) -> bool:
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT id, file_path FROM source_documents WHERE id = ?", (doc_id,)
            ).fetchone()
            if row is None:
                return False
            file_path = row["file_path"]
        self._remove_document_index_only(doc_id)
        if file_path:
            fp = Path(file_path)
            if fp.is_file() and _is_within_dir(fp, self.kb_dir):
                fp.unlink(missing_ok=True)
        # Names alone never confer ownership of a directory or its other files.
        folder = self.cache_folder(doc_id)
        meta = folder / "meta.json"
        if folder.parent == self.kb_dir and not folder.is_symlink() and meta.is_file():
            try:
                info = read_json(meta)
                if (isinstance(info, dict) and info.get("id") == doc_id
                        and info.get("managed_cache") is True):
                    for name in ("parsed.md", "toc.json", "meta.json"):
                        (folder / name).unlink(missing_ok=True)
                    folder.rmdir()  # succeeds only for an empty cache
            except (ValueError, OSError):
                pass
        return True

    def _reindex_existing_document_sync(self, doc_id: str, source_file: Path) -> bool:
        """Re-parse an already-tracked document whose underlying file changed on disk."""
        if not source_file.is_file() or source_file.stat().st_size == 0:
            return False
        doc = self.get_document(doc_id)
        if doc is None:
            return False
        target_dir = self.cache_folder(doc_id)
        parser = default_parser_registry.get("pymupdf")
        try:
            parsed = parser.parse(source_file, str(doc.get("title") or source_file.stem))
        except Exception:
            return False
        chunks = chunk_parsed_document(parsed)
        if not chunks:
            return False
        toc_dicts = [asdict(item) for item in parsed.toc]
        try:
            target_dir.mkdir(parents=True)
            created = True
        except FileExistsError:
            created = False
        atomic_write_text(target_dir / "parsed.md", parsed.markdown)
        atomic_write_json(target_dir / "toc.json", toc_dicts)
        try:
            with self.db.session() as conn:
                if self.db.vec_available:
                    has_vec = conn.execute(
                        "SELECT 1 FROM sqlite_master WHERE name = 'doc_chunks_vec'"
                    ).fetchone()
                    if has_vec:
                        conn.execute(
                            """
                            DELETE FROM doc_chunks_vec
                            WHERE chunk_id IN (SELECT id FROM doc_chunks WHERE doc_id = ?)
                            """,
                            (doc_id,),
                        )
                conn.execute("DELETE FROM doc_chunks WHERE doc_id = ?", (doc_id,))
                conn.execute(
                    """
                    UPDATE source_documents
                    SET file_path = ?, parser_type = ?, toc_json = ?, page_count = ?,
                        embedding_model = 'fts-only', embedding_dim = 0, status = 'ready'
                    WHERE id = ?
                    """,
                    (
                        str(source_file.resolve()),
                        parsed.parser_type,
                        json.dumps(toc_dicts, ensure_ascii=False),
                        parsed.page_count,
                        doc_id,
                    ),
                )
                for ch in chunks:
                    chunk_id = f"{doc_id}_{ch.chunk_index:04d}"
                    conn.execute(
                        """
                        INSERT INTO doc_chunks(
                            id, doc_id, chunk_index, page_start, page_end,
                            heading_path, content, meta_json
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, '{}')
                        """,
                        (
                            chunk_id,
                            doc_id,
                            ch.chunk_index,
                            ch.page_start,
                            ch.page_end,
                            ch.heading_path,
                            ch.content,
                        ),
                    )
        except Exception:
            return False
        self._sync_doc_meta(doc_id, source_file, created=created)
        return True

    def _import_disk_file_sync(
        self,
        source_file: Path,
        *,
        doc_id: str | None = None,
        doc_dir: Path | None = None,
        title_override: str | None = None,
        category_id: str | None = None,
    ) -> bool:
        """Synchronously parse (or reuse valid cached parsed.md), chunk, and index a local file."""
        if not source_file.is_file() or source_file.stat().st_size == 0:
            return False
        resolved_id = doc_id or uuid.uuid4().hex[:12]
        target_dir = doc_dir or (self.kb_dir / ascii_kb_folder(resolved_id))
        created_new_dir = not target_dir.exists()
        target_dir.mkdir(parents=True, exist_ok=True)

        def _cleanup_on_fail() -> None:
            if created_new_dir and _is_managed_kb_folder_name(target_dir.name):
                shutil.rmtree(target_dir, ignore_errors=True)

        current_fp = _file_fingerprint(source_file)
        cached_fp = ""
        meta_owned = False
        meta_path = target_dir / "meta.json"
        if meta_path.is_file():
            try:
                raw_m = read_json(meta_path)
                if isinstance(raw_m, dict):
                    meta_owned = raw_m.get("managed_cache") is True
                    cached_fp = str(raw_m.get("source_fingerprint") or "")
            except (OSError, ValueError):
                cached_fp = ""

        # Fast path: reuse existing parsed.md + toc.json only if fingerprint matches (or legacy)
        parsed = None
        if cached_fp == current_fp and cached_fp:
            parsed = _reconstruct_parsed_from_cache(
                target_dir / "parsed.md",
                target_dir / "toc.json",
                source_file,
                title_override=title_override,
            )
        if parsed is None:
            fallback_title = (
                title_override.strip()
                if title_override and title_override.strip().lower() != "original"
                else (
                    source_file.stem
                    if source_file.stem.lower() != "original"
                    else (_extract_pdf_title_fast(source_file) or resolved_id)
                )
            )
            parser = default_parser_registry.get("pymupdf")
            try:
                parsed = parser.parse(source_file, fallback_title)
            except Exception:
                _cleanup_on_fail()
                return False
            toc_dicts = [asdict(item) for item in parsed.toc]
            parsed.title = _infer_title_from_artifacts(
                source_file, toc_dicts, parsed.markdown, title_override
            )
            chunks = chunk_parsed_document(parsed)
            if not chunks:
                _cleanup_on_fail()
                return False
            atomic_write_text(target_dir / "parsed.md", parsed.markdown)
            atomic_write_json(target_dir / "toc.json", toc_dicts)
        else:
            toc_dicts = [asdict(item) for item in parsed.toc]
            chunks = chunk_parsed_document(parsed)
            if not chunks:
                _cleanup_on_fail()
                return False

        cat_obj = self.get_category(category_id) if category_id else None
        try:
            atomic_write_json(
                target_dir / "meta.json",
                {
                    "id": resolved_id,
                    "title": parsed.title,
                    "category_id": category_id,
                    "category_name": cat_obj["name"] if cat_obj else "",
                    "original_filename": source_file.name,
                    "managed_cache": created_new_dir or bool(meta_owned),
                    "source_fingerprint": current_fp,
                },
            )
        except OSError:
            pass

        now = datetime.now(UTC).isoformat()
        try:
            with self.db.session() as conn:
                if conn.execute(
                    "SELECT 1 FROM source_documents WHERE id = ?", (resolved_id,)
                ).fetchone():
                    _cleanup_on_fail()
                    return False
                conn.execute(
                    """
                    INSERT INTO source_documents(
                        id, title, file_path, parser_type, status, toc_json,
                        page_count, embedding_model, embedding_dim, category_id, created_at
                    )
                    VALUES (?, ?, ?, ?, 'ready', ?, ?, 'fts-only', 0, ?, ?)
                    """,
                    (
                        resolved_id,
                        parsed.title,
                        str(source_file.resolve()),
                        parsed.parser_type,
                        json.dumps(toc_dicts, ensure_ascii=False),
                        parsed.page_count,
                        category_id,
                        now,
                    ),
                )
                for ch in chunks:
                    chunk_id = f"{resolved_id}_{ch.chunk_index:04d}"
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO doc_chunks(
                            id, doc_id, chunk_index, page_start, page_end,
                            heading_path, content, meta_json
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, '{}')
                        """,
                        (
                            chunk_id,
                            resolved_id,
                            ch.chunk_index,
                            ch.page_start,
                            ch.page_end,
                            ch.heading_path,
                            ch.content,
                        ),
                    )
        except Exception:
            _cleanup_on_fail()
            return False
        return True

    def refresh_from_disk(self, *, prune_missing: bool = True) -> dict[str, Any]:
        with self._refresh_lock:
            return self._refresh(prune_missing)

    def _refresh(self, prune_missing: bool) -> dict[str, Any]:
        """Reconcile SQLite KB records with actual local folders and files under kb_dir."""
        self.kb_dir.mkdir(parents=True, exist_ok=True)
        kb_root = self.kb_dir.resolve()
        removed = 0
        updated = 0
        imported = 0

        with self.db.session() as conn:
            rows = conn.execute("SELECT id, file_path, status FROM source_documents").fetchall()

        tracked_ids: set[str] = set()
        tracked_files: set[Path] = set()
        tracked_doc_dirs: set[Path] = set()

        for row in rows:
            doc_id = str(row["id"])
            fp = Path(str(row["file_path"])) if row["file_path"] else None
            folder_ok = False
            resolved_file: Path | None = None
            if fp and fp.is_file() and _is_within_dir(fp, kb_root):
                folder_ok = True
                resolved_file = fp.resolve()
            elif (
                fp
                and fp.parent.is_dir()
                and fp.parent.resolve().parent == kb_root
                and _is_managed_kb_folder_name(fp.parent.name)
            ):
                origs = [p for p in fp.parent.glob("original.*") if p.is_file()]
                if origs:
                    folder_ok = True
                    resolved_file = origs[0].resolve()
            if not folder_ok:
                for cand_dir in (
                    self.kb_dir / ascii_kb_folder(doc_id),
                    self.kb_dir / f"doc_{doc_id}",
                ):
                    if cand_dir.is_dir():
                        origs = [p for p in cand_dir.glob("original.*") if p.is_file()]
                        if origs:
                            folder_ok = True
                            resolved_file = origs[0].resolve()
                            break
            if not folder_ok:
                if prune_missing:
                    # Index-only cleanup: NEVER delete physical user directories during refresh
                    self._remove_document_index_only(doc_id)
                    removed += 1
                else:
                    tracked_ids.add(doc_id)
            else:
                tracked_ids.add(doc_id)
                if resolved_file is not None:
                    tracked_files.add(resolved_file)
                    if str(resolved_file) != str(row["file_path"]):
                        with self.db.session() as conn:
                            conn.execute(
                                "UPDATE source_documents SET file_path = ? WHERE id = ?",
                                (str(resolved_file), doc_id),
                            )
                        updated += 1
                cache_dir = self.cache_folder(doc_id)
                if cache_dir.is_dir():
                    tracked_doc_dirs.add(cache_dir.resolve())
                meta_path = cache_dir / "meta.json"
                if resolved_file is not None:
                    try:
                        raw_meta = read_json(meta_path)
                        stored_fp = (
                            str(raw_meta.get("source_fingerprint") or "")
                            if isinstance(raw_meta, dict)
                            else ""
                        )
                    except (OSError, ValueError):
                        stored_fp = ""
                    cur_fp = _file_fingerprint(resolved_file)
                    if stored_fp != cur_fp or row["status"] != "ready":
                        if self._reindex_existing_document_sync(doc_id, resolved_file):
                            updated += 1
                        else:
                            with self.db.session() as conn:
                                conn.execute(
                                    "UPDATE source_documents SET status='stale' WHERE id=?",
                                    (doc_id,),
                                )

        categories_by_name = {
            c["name"].strip().lower(): c["id"] for c in self.list_categories() if c.get("name")
        }

        # 1. Discover untracked app-managed folders (kb_<id> / doc_<id> copied from another root)
        for child in sorted(self.kb_dir.iterdir()):
            if not child.is_dir() or child.name.startswith("."):
                continue
            if not _is_managed_kb_folder_name(child.name):
                continue
            resolved_child = child.resolve()
            if resolved_child in tracked_doc_dirs:
                continue
            origs = [
                p
                for p in child.glob("original.*")
                if p.is_file() and p.suffix.lower() in SUPPORTED_KB_EXTS
            ]
            if not origs:
                continue
            orig_file = origs[0].resolve()
            if orig_file in tracked_files:
                tracked_doc_dirs.add(resolved_child)
                continue
            meta: dict[str, Any] = {}
            meta_path = child / "meta.json"
            if meta_path.is_file():
                try:
                    raw_meta = read_json(meta_path)
                    if isinstance(raw_meta, dict):
                        meta = raw_meta
                except (OSError, ValueError):
                    meta = {}
            cand_id = str(meta.get("id") or "").strip()
            if not cand_id or child.name not in (ascii_kb_folder(cand_id), f"doc_{cand_id}"):
                # User folder: import the original as a bare file into a separate cache.
                continue
            if cand_id in tracked_ids:
                continue
            cat_id: str | None = None
            meta_cat_id = str(meta.get("category_id") or "").strip()
            meta_cat_name = str(meta.get("category_name") or "").strip()
            if meta_cat_id and self.get_category(meta_cat_id) is not None:
                cat_id = meta_cat_id
            elif meta_cat_name:
                cat_id = categories_by_name.get(meta_cat_name.lower())
                if cat_id is None:
                    try:
                        created_cat = self.create_category(meta_cat_name)
                        cat_id = created_cat["id"]
                        categories_by_name[meta_cat_name.lower()] = cat_id
                    except Exception:
                        cat_id = None
            title_hint = str(meta.get("title") or "").strip() or None
            if self._import_disk_file_sync(
                orig_file,
                doc_id=cand_id,
                doc_dir=child,
                title_override=title_hint,
                category_id=cat_id,
            ):
                imported += 1
                tracked_ids.add(cand_id)
                tracked_files.add(orig_file)
                tracked_doc_dirs.add(resolved_child)

        # 2. Discover newly dropped raw files directly inside kb_dir or user subfolders
        for fp in sorted(self.kb_dir.rglob("*")):
            if not fp.is_file():
                continue
            rel = fp.relative_to(self.kb_dir)
            if any(part.startswith(".") for part in rel.parts):
                continue
            if fp.suffix.lower() not in SUPPORTED_KB_EXTS:
                continue
            resolved_fp = fp.resolve()
            if resolved_fp in tracked_files:
                continue
            if any(_is_within_dir(resolved_fp, d) for d in tracked_doc_dirs):
                continue
            # Skip internal parsed.md inside any managed doc_*/kb_* folder
            if fp.name == "parsed.md" and _is_managed_kb_folder_name(fp.parent.name):
                continue
            cat_id = None
            if len(rel.parts) >= 2:
                cat_id = categories_by_name.get(rel.parts[0].strip().lower())
            new_id = uuid.uuid4().hex[:12]
            new_doc_dir = self.kb_dir / ascii_kb_folder(new_id)
            if self._import_disk_file_sync(
                resolved_fp,
                doc_id=new_id,
                doc_dir=new_doc_dir,
                title_override=fp.stem,
                category_id=cat_id,
            ):
                imported += 1
                tracked_ids.add(new_id)
                tracked_files.add(resolved_fp)
                tracked_doc_dirs.add(new_doc_dir.resolve())

        return {
            "documents": self.list_documents(),
            "categories": self.list_categories(),
            "removed_count": removed,
            "updated_count": updated,
            "imported_count": imported,
        }

    def sync_for_generation(self) -> dict[str, Any]:
        """Non-destructive auto-refresh right before generation (never prunes existing indexes)."""
        try:
            return self.refresh_from_disk(prune_missing=False)
        except Exception:
            return {"removed_count": 0, "updated_count": 0, "imported_count": 0}

    # ---------- Category-Enforced Hybrid Search ----------

    async def search(
        self,
        query: str,
        embedding_cfg: EmbeddingConfig,
        category_ids: list[str] | None = None,
        top_k: int = 8,
        embedder_override: BaseEmbedder | None = None,
        enable_doc_diversity: bool = True,
    ) -> list[dict[str, Any]]:
        """Hybrid FTS5 + sqlite-vec RRF search with multi-document diversity coverage."""
        query = query.strip()
        if not query:
            return []

        allowed_doc_ids = self.resolve_doc_ids_for_categories(category_ids)
        if not allowed_doc_ids:
            return []

        doc_count = len(allowed_doc_ids)
        # Dynamically scale effective top_k and candidate pool when many docs are mounted
        if enable_doc_diversity and doc_count >= 3:
            effective_top_k = max(top_k, min(doc_count * 2, top_k + 6))
            candidate_limit = max(effective_top_k * 4, doc_count * 4)
        else:
            effective_top_k = top_k
            candidate_limit = max(top_k * 3, 12)

        fts_ranks: dict[str, int] = {}
        vec_ranks: dict[str, int] = {}

        # 1. FTS5 search: prefer strict AND match for multi-token queries so common single words
        #    (e.g. "learning" in "reinforcement learning") do not pull in unrelated documents.
        fts_strict_expr = _build_fts_query(query, require_all=True)
        fts_expr = _build_fts_query(query, require_all=False)
        placeholders = ",".join("?" for _ in allowed_doc_ids)
        with self.db.session() as conn:
            if fts_strict_expr and " AND " in fts_strict_expr:
                sql = (
                    f"SELECT chunk_id FROM doc_chunks_fts "
                    f"WHERE doc_chunks_fts MATCH ? AND doc_id IN ({placeholders}) "
                    f"ORDER BY bm25(doc_chunks_fts) LIMIT ?"
                )
                rows = conn.execute(
                    sql, [fts_strict_expr, *allowed_doc_ids, candidate_limit]
                ).fetchall()
                for rank, r in enumerate(rows, start=1):
                    fts_ranks[r["chunk_id"]] = rank

            if not fts_ranks and fts_expr:
                sql = (
                    f"SELECT chunk_id FROM doc_chunks_fts "
                    f"WHERE doc_chunks_fts MATCH ? AND doc_id IN ({placeholders}) "
                    f"ORDER BY bm25(doc_chunks_fts) LIMIT ?"
                )
                rows = conn.execute(sql, [fts_expr, *allowed_doc_ids, candidate_limit]).fetchall()
                for rank, r in enumerate(rows, start=1):
                    fts_ranks[r["chunk_id"]] = rank

            if not fts_ranks:
                like_pat = f"%{query[:32]}%"
                rows = conn.execute(
                    f"SELECT id AS chunk_id FROM doc_chunks "
                    f"WHERE doc_id IN ({placeholders}) AND content LIKE ? LIMIT ?",
                    [*allowed_doc_ids, like_pat, candidate_limit],
                ).fetchall()
                for rank, r in enumerate(rows, start=1):
                    fts_ranks[r["chunk_id"]] = rank

        # 2. sqlite-vec dense retrieval (with distance ceiling to filter out irrelevant noise)
        if self.db.vec_available:
            with self.db.session() as conn:
                meta = conn.execute("SELECT value FROM vec_meta WHERE key = 'dim'").fetchone()
                vec_dim = int(meta["value"]) if meta else 0
            if vec_dim > 0:
                embedder = embedder_override or build_embedder(embedding_cfg)
                q_vecs = await embedder.embed([query])
                if q_vecs and len(q_vecs[0]) == vec_dim:
                    # For real neural embeddings (dim >= 64, unit-normalized), L2 distance
                    # <= 1.22 corresponds to cos_sim >= 0.25. Apply a stricter ceiling when
                    # FTS found nothing so nonsense queries don't return unrelated neighbors.
                    max_vec_dist: float | None = (
                        (1.22 if fts_ranks else 1.12) if vec_dim >= 64 else None
                    )
                    with self.db.session() as conn:
                        raw_hits = conn.execute(
                            "SELECT chunk_id, distance FROM doc_chunks_vec "
                            "WHERE embedding MATCH ? AND k = ? AND chunk_id IN "
                            f"(SELECT id FROM doc_chunks WHERE doc_id IN ({placeholders})) "
                            "ORDER BY distance",
                            (_pack_f32(q_vecs[0]), candidate_limit, *allowed_doc_ids),
                        ).fetchall()
                        rank_idx = 0
                        for hit in raw_hits:
                            dist = float(hit["distance"])
                            if (
                                max_vec_dist is not None
                                and dist > max_vec_dist
                                and hit["chunk_id"] not in fts_ranks
                            ):
                                continue
                            rank_idx += 1
                            vec_ranks[hit["chunk_id"]] = rank_idx

        # 3. Reciprocal Rank Fusion (k = 60)
        rrf_k = 60.0
        candidate_ids = set(fts_ranks.keys()) | set(vec_ranks.keys())
        if not candidate_ids:
            return []

        scored: list[tuple[str, float, str]] = []
        for cid in candidate_ids:
            s_fts = 1.0 / (rrf_k + fts_ranks[cid]) if cid in fts_ranks else 0.0
            s_vec = 1.0 / (rrf_k + vec_ranks[cid]) if cid in vec_ranks else 0.0
            source = (
                "hybrid"
                if (cid in fts_ranks and cid in vec_ranks)
                else ("vec" if cid in vec_ranks else "fts")
            )
            scored.append((cid, s_fts + s_vec, source))

        scored.sort(key=lambda item: item[1], reverse=True)
        pool_items = scored[: max(effective_top_k * 3, candidate_limit)]
        pool_ids = [item[0] for item in pool_items]

        hit_placeholders = ",".join("?" for _ in pool_ids)
        # Categories may have changed while awaiting the embedding provider.
        category_filter = ""
        if category_ids:
            marks = ",".join("?" for _ in category_ids)
            category_filter = f"AND d.category_id IN ({marks})"
        with self.db.session() as conn:
            rows = conn.execute(
                f"""
                SELECT c.id, c.doc_id, d.title AS doc_title, d.category_id,
                       cat.name AS category_name,
                       c.page_start, c.page_end, c.heading_path, c.content
                FROM doc_chunks c
                JOIN source_documents d ON d.id = c.doc_id
                LEFT JOIN kb_categories cat ON cat.id = d.category_id
                WHERE c.id IN ({hit_placeholders}) AND d.category_id IS NOT NULL
                  AND d.status='ready'
                {category_filter}
                """,
                [*pool_ids, *(category_ids or [])],
            ).fetchall()
        row_map = {r["id"]: r for r in rows}

        # 4. Two-stage diversity rerank across documents so newly added books aren't crowded out
        if enable_doc_diversity and doc_count >= 2:
            per_doc: dict[str, list[tuple[str, float, str]]] = {}
            doc_order: list[str] = []
            for item in pool_items:
                r = row_map.get(item[0])
                if r is None:
                    continue
                did = str(r["doc_id"])
                if did not in per_doc:
                    per_doc[did] = []
                    doc_order.append(did)
                per_doc[did].append(item)

            selected: list[tuple[str, float, str]] = []
            seen_cids: set[str] = set()
            # Stage A: guarantee top-1 hit from each relevant matched document first
            # (skip low-scoring tail docs so unrelated books are not promoted above strong hits)
            top_score = pool_items[0][1] if pool_items else 0.0
            min_diversity_score = top_score * 0.65
            for did in doc_order:
                if len(selected) >= effective_top_k:
                    break
                best = per_doc[did][0]
                if best[1] < min_diversity_score:
                    continue
                selected.append(best)
                seen_cids.add(best[0])
            # Stage B: fill remaining quota by global RRF score
            for item in pool_items:
                if len(selected) >= effective_top_k:
                    break
                if item[0] in seen_cids or item[0] not in row_map:
                    continue
                selected.append(item)
                seen_cids.add(item[0])
            top_items = selected
        else:
            top_items = [item for item in pool_items if item[0] in row_map][:effective_top_k]

        results: list[dict[str, Any]] = []
        for cid, score, source in top_items:
            r = row_map.get(cid)
            if r is None:
                continue
            results.append(
                {
                    "chunk_id": r["id"],
                    "doc_id": r["doc_id"],
                    "doc_title": r["doc_title"],
                    "category_id": r["category_id"],
                    "category_name": r["category_name"] or "",
                    "page_start": r["page_start"],
                    "page_end": r["page_end"],
                    "heading_path": r["heading_path"],
                    "content": r["content"],
                    "score": round(score, 6),
                    "match_source": source,
                }
            )
        return results

    def get_tocs_for_categories(self, category_ids: list[str]) -> list[dict[str, Any]]:
        doc_ids = self.resolve_doc_ids_for_categories(category_ids)
        if not doc_ids:
            return []
        placeholders = ",".join("?" for _ in doc_ids)
        with self.db.session() as conn:
            rows = conn.execute(
                f"""
                SELECT d.id, d.title, d.page_count, d.toc_json, cat.name AS category_name
                FROM source_documents d
                LEFT JOIN kb_categories cat ON cat.id = d.category_id
                WHERE d.id IN ({placeholders})
                """,
                doc_ids,
            ).fetchall()
        return [
            {
                "id": r["id"],
                "title": r["title"],
                "category_name": r["category_name"] or "",
                "page_count": r["page_count"],
                "toc": json.loads(r["toc_json"]),
            }
            for r in rows
        ]

    def get_document_file_path(self, doc_id: str) -> tuple[dict[str, Any], Path | None] | None:
        with self.db.session() as conn:
            row = conn.execute(
                """
                SELECT d.*, cat.name AS category_name, COUNT(c.id) AS chunk_count
                FROM source_documents d
                LEFT JOIN kb_categories cat ON cat.id = d.category_id
                LEFT JOIN doc_chunks c ON c.doc_id = d.id
                WHERE d.id = ?
                GROUP BY d.id
                """,
                (doc_id,),
            ).fetchone()
        if row is None:
            return None
        doc = self._row_to_doc(row)
        fp = Path(str(row["file_path"])) if row["file_path"] else None
        if fp is not None and fp.is_file():
            return doc, fp
        folder = self.doc_folder(doc_id, str(row["file_path"] or ""))
        if folder.is_dir():
            for cand in sorted(folder.glob("original.*")):
                if cand.is_file():
                    return doc, cand
        return doc, None

    def get_document_content(self, doc_id: str) -> dict[str, Any] | None:
        res = self.get_document_file_path(doc_id)
        if res is None:
            return None
        doc, orig_path = res
        if doc["status"] != "ready":
            return {**doc, "markdown": "文件已变更，解析失败，请修复原文件后刷新。",
                    "has_original_file": orig_path is not None,
                    "original_url": f"/api/kb/documents/{doc_id}/file" if orig_path else None}
        cache_dir = self.cache_folder(doc_id)
        local_dir = Path(doc["local_path"])
        markdown = ""
        for cand in (cache_dir / "parsed.md", local_dir / "parsed.md"):
            if cand.is_file():
                markdown = cand.read_text(encoding="utf-8", errors="replace")
                break
        if (
            not markdown
            and orig_path is not None
            and orig_path.suffix.lower() in {".md", ".markdown", ".txt"}
        ):
            markdown = orig_path.read_text(encoding="utf-8", errors="replace")

        ext = orig_path.suffix.lower() if orig_path is not None else doc.get("file_ext", "")
        return {
            **doc,
            "file_ext": ext,
            "has_original_file": orig_path is not None and orig_path.is_file(),
            "original_url": f"/api/kb/documents/{doc_id}/file" if orig_path else None,
            "markdown": markdown,
        }

    def _row_to_doc(self, row: Any) -> dict[str, Any]:
        file_path_str = str(row["file_path"] or "")
        folder = self.doc_folder(str(row["id"]), file_path_str)
        file_ext = Path(file_path_str).suffix.lower() if file_path_str else ""
        return {
            "id": row["id"],
            "title": row["title"],
            "local_path": str(folder),
            "folder_exists": folder.is_dir(),
            "file_ext": file_ext,
            "parser_type": row["parser_type"],
            "status": row["status"],
            "toc": json.loads(row["toc_json"]),
            "page_count": row["page_count"],
            "chunk_count": int(row["chunk_count"]),
            "embedding_model": row["embedding_model"],
            "embedding_dim": row["embedding_dim"],
            "category_id": row["category_id"],
            "category_name": row["category_name"],
            "created_at": row["created_at"],
        }
