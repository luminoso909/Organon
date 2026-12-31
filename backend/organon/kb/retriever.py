"""Global Knowledge Base ingestion, category management, and FTS5 + sqlite-vec RRF retrieval."""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import struct
import uuid
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, BinaryIO

from organon.db.connection import Database
from organon.db.schema import ensure_vec_table
from organon.kb.chunker import chunk_parsed_document
from organon.kb.embedder import BaseEmbedder, build_embedder
from organon.kb.parser import PostParseAuditHook, default_parser_registry
from organon.models.settings import EmbeddingConfig
from organon.storage.course_fs import (
    ResourceDirectoryMissingError,
    ascii_kb_folder,
    atomic_write_json,
    atomic_write_text,
)


def _pack_f32(vec: list[float]) -> bytes:
    return struct.pack(f"{len(vec)}f", *vec)


def _build_fts_query(raw_query: str) -> str:
    """Convert arbitrary user text (English/Chinese/math) into a safe FTS5 MATCH expression."""
    tokens = re.findall(r"[A-Za-z0-9_]+|[\u4e00-\u9fff]+", raw_query)
    if not tokens:
        return ""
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
        return self.get_document(doc_id)

    def resolve_doc_ids_for_categories(self, category_ids: list[str] | None) -> list[str]:
        """Resolve categorized document IDs matching the given categories."""
        with self.db.session() as conn:
            if category_ids is None:
                rows = conn.execute(
                    "SELECT id FROM source_documents WHERE category_id IS NOT NULL"
                ).fetchall()
            else:
                if not category_ids:
                    return []
                placeholders = ",".join("?" for _ in category_ids)
                rows = conn.execute(
                    f"SELECT id FROM source_documents WHERE category_id IN ({placeholders})",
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
        if audit_hook is not None:
            parsed = await audit_hook(parsed)

        toc_dicts = [asdict(item) for item in parsed.toc]
        atomic_write_text(doc_dir / "parsed.md", parsed.markdown)
        atomic_write_json(doc_dir / "toc.json", toc_dicts)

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

    def delete_document(self, doc_id: str) -> bool:
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT id, file_path FROM source_documents WHERE id = ?", (doc_id,)
            ).fetchone()
            if row is None:
                return False
            file_path = row["file_path"]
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
        for candidate in {
            Path(file_path).parent if file_path else None,
            self.kb_dir / ascii_kb_folder(doc_id),
            self.kb_dir / doc_id,
        }:
            if candidate is not None and candidate.exists() and candidate.parent == self.kb_dir:
                shutil.rmtree(candidate, ignore_errors=True)
        return True

    def refresh_from_disk(self) -> dict[str, Any]:
        """Reconcile SQLite KB records with actual local folders under kb_dir."""
        self.kb_dir.mkdir(parents=True, exist_ok=True)
        removed = 0
        updated = 0
        with self.db.session() as conn:
            rows = conn.execute("SELECT id, file_path FROM source_documents").fetchall()

        for row in rows:
            doc_id = str(row["id"])
            fp = Path(str(row["file_path"])) if row["file_path"] else None
            folder_ok = False
            resolved_file: Path | None = None
            if fp and fp.parent.is_dir() and fp.parent.parent == self.kb_dir:
                folder_ok = True
                resolved_file = fp
            else:
                for cand_dir in (self.kb_dir / ascii_kb_folder(doc_id), self.kb_dir / doc_id):
                    if cand_dir.is_dir():
                        folder_ok = True
                        origs = list(cand_dir.glob("original.*"))
                        resolved_file = origs[0] if origs else (cand_dir / "original.pdf")
                        break
            if not folder_ok:
                self.delete_document(doc_id)
                removed += 1
            elif resolved_file is not None and str(resolved_file) != str(row["file_path"]):
                with self.db.session() as conn:
                    conn.execute(
                        "UPDATE source_documents SET file_path = ? WHERE id = ?",
                        (str(resolved_file), doc_id),
                    )
                updated += 1

        return {
            "documents": self.list_documents(),
            "categories": self.list_categories(),
            "removed_count": removed,
            "updated_count": updated,
        }

    # ---------- Category-Enforced Hybrid Search ----------

    async def search(
        self,
        query: str,
        embedding_cfg: EmbeddingConfig,
        category_ids: list[str] | None = None,
        top_k: int = 8,
        embedder_override: BaseEmbedder | None = None,
    ) -> list[dict[str, Any]]:
        """Hybrid FTS5 + sqlite-vec RRF search restricted strictly to categorized documents."""
        query = query.strip()
        if not query:
            return []

        allowed_doc_ids = self.resolve_doc_ids_for_categories(category_ids)
        if not allowed_doc_ids:
            return []

        fts_ranks: dict[str, int] = {}
        vec_ranks: dict[str, int] = {}

        # 1. FTS5 search
        fts_expr = _build_fts_query(query)
        placeholders = ",".join("?" for _ in allowed_doc_ids)
        with self.db.session() as conn:
            if fts_expr:
                sql = (
                    f"SELECT chunk_id FROM doc_chunks_fts "
                    f"WHERE doc_chunks_fts MATCH ? AND doc_id IN ({placeholders}) "
                    f"ORDER BY bm25(doc_chunks_fts) LIMIT ?"
                )
                rows = conn.execute(sql, [fts_expr, *allowed_doc_ids, top_k * 3]).fetchall()
                for rank, r in enumerate(rows, start=1):
                    fts_ranks[r["chunk_id"]] = rank

            if not fts_ranks:
                like_pat = f"%{query[:32]}%"
                rows = conn.execute(
                    f"SELECT id AS chunk_id FROM doc_chunks "
                    f"WHERE doc_id IN ({placeholders}) AND content LIKE ? LIMIT ?",
                    [*allowed_doc_ids, like_pat, top_k * 2],
                ).fetchall()
                for rank, r in enumerate(rows, start=1):
                    fts_ranks[r["chunk_id"]] = rank

        # 2. sqlite-vec dense retrieval
        if self.db.vec_available:
            with self.db.session() as conn:
                meta = conn.execute("SELECT value FROM vec_meta WHERE key = 'dim'").fetchone()
                vec_dim = int(meta["value"]) if meta else 0
            if vec_dim > 0:
                embedder = embedder_override or build_embedder(embedding_cfg)
                q_vecs = await embedder.embed([query])
                if q_vecs and len(q_vecs[0]) == vec_dim:
                    with self.db.session() as conn:
                        raw_hits = conn.execute(
                            "SELECT chunk_id, distance FROM doc_chunks_vec "
                            "WHERE embedding MATCH ? AND k = ? AND chunk_id IN "
                            f"(SELECT id FROM doc_chunks WHERE doc_id IN ({placeholders})) "
                            "ORDER BY distance",
                            (_pack_f32(q_vecs[0]), top_k * 4, *allowed_doc_ids),
                        ).fetchall()
                        for rank, hit in enumerate(raw_hits, start=1):
                            vec_ranks[hit["chunk_id"]] = rank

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
        top_items = scored[:top_k]
        top_ids = [item[0] for item in top_items]

        hit_placeholders = ",".join("?" for _ in top_ids)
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
                {category_filter}
                """,
                [*top_ids, *(category_ids or [])],
            ).fetchall()
        row_map = {r["id"]: r for r in rows}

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
        folder = Path(doc["local_path"])
        parsed_md_path = folder / "parsed.md"
        markdown = ""
        if parsed_md_path.is_file():
            markdown = parsed_md_path.read_text(encoding="utf-8", errors="replace")
        elif orig_path is not None and orig_path.suffix.lower() in {".md", ".markdown", ".txt"}:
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
