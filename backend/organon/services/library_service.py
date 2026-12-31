"""Read-only linked local Library service (supports nested folders like Zotero storage)."""

from __future__ import annotations

import os
import threading
import uuid
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from organon.kb.parser import default_parser_registry
from organon.storage.course_fs import atomic_write_json, read_json

SUPPORTED_LIBRARY_EXTS: frozenset[str] = frozenset(
    {".pdf", ".md", ".markdown", ".txt", ".epub", ".azw3", ".mobi"}
)


class LibraryFileMissingError(FileNotFoundError):
    """Raised when a linked library file has been moved or deleted on disk."""


class LibraryService:
    """Manages read-only links to external local folders and flattened document metadata."""

    def __init__(self, library_dir: Path) -> None:
        self.library_dir = library_dir
        self.library_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    @property
    def _index_path(self) -> Path:
        self.library_dir.mkdir(parents=True, exist_ok=True)
        return self.library_dir / "library.json"

    def _load_raw(self) -> dict[str, Any]:
        path = self._index_path
        if not path.is_file():
            return {"folders": [], "items": []}
        try:
            data = read_json(path)
            if isinstance(data, dict):
                folders = data.get("folders")
                items = data.get("items")
                return {
                    "folders": folders if isinstance(folders, list) else [],
                    "items": items if isinstance(items, list) else [],
                }
        except Exception:
            pass
        return {"folders": [], "items": []}

    def _save_raw(self, data: dict[str, Any]) -> None:
        atomic_write_json(self._index_path, data)

    def _scan_folder_into(self, data: dict[str, Any], folder: dict[str, Any]) -> int:
        root = Path(str(folder["path"]))
        if not root.is_dir():
            return 0
        folder_id = str(folder["id"])
        existing_by_path: dict[str, dict[str, Any]] = {
            str(it.get("file_path", "")): it for it in data["items"]
        }
        now = datetime.now(UTC).isoformat()
        added = 0

        for dirpath, dirnames, filenames in os.walk(root):
            # Skip hidden directories (e.g. .git, .obsidian)
            dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
            for fname in sorted(filenames):
                if fname.startswith("."):
                    continue
                ext = Path(fname).suffix.lower()
                if ext not in SUPPORTED_LIBRARY_EXTS:
                    continue
                fpath = Path(dirpath) / fname
                try:
                    resolved = str(fpath.resolve())
                    st = fpath.stat()
                except OSError:
                    continue
                if resolved in existing_by_path:
                    item = existing_by_path[resolved]
                    item["folder_id"] = folder_id
                    item["original_name"] = fname
                    item["file_ext"] = ext
                    item["size_bytes"] = int(st.st_size)
                    item["mtime"] = float(st.st_mtime)
                else:
                    new_item = {
                        "id": f"lib_{uuid.uuid4().hex[:12]}",
                        "folder_id": folder_id,
                        "file_path": resolved,
                        "display_name": Path(fname).stem,
                        "original_name": fname,
                        "file_ext": ext,
                        "size_bytes": int(st.st_size),
                        "mtime": float(st.st_mtime),
                        "created_at": now,
                    }
                    data["items"].append(new_item)
                    existing_by_path[resolved] = new_item
                    added += 1
        return added

    def _hydrate_state(self, data: dict[str, Any]) -> dict[str, Any]:
        items_out: list[dict[str, Any]] = []
        counts_by_folder: dict[str, int] = {}
        for it in data["items"]:
            fp = Path(str(it.get("file_path", "")))
            exists = fp.is_file()
            fid = str(it.get("folder_id", ""))
            if exists:
                counts_by_folder[fid] = counts_by_folder.get(fid, 0) + 1
            items_out.append(
                {
                    "id": str(it["id"]),
                    "folder_id": fid,
                    "file_path": str(it.get("file_path", "")),
                    "display_name": str(it.get("display_name") or Path(str(fp)).stem),
                    "original_name": str(it.get("original_name") or fp.name),
                    "file_ext": str(it.get("file_ext") or fp.suffix.lower()),
                    "size_bytes": int(it.get("size_bytes", 0)),
                    "mtime": float(it.get("mtime", 0.0)),
                    "exists": exists,
                    "created_at": str(it.get("created_at", "")),
                }
            )
        items_out.sort(key=lambda x: x["display_name"].lower())

        folders_out: list[dict[str, Any]] = []
        for f in data["folders"]:
            p = Path(str(f.get("path", "")))
            fid = str(f["id"])
            folders_out.append(
                {
                    "id": fid,
                    "name": str(f.get("name") or p.name or str(p)),
                    "path": str(f.get("path", "")),
                    "exists": p.is_dir(),
                    "item_count": counts_by_folder.get(fid, 0),
                    "created_at": str(f.get("created_at", "")),
                }
            )

        return {
            "library_dir": str(self.library_dir),
            "folders": folders_out,
            "items": items_out,
        }

    def list_state(self) -> dict[str, Any]:
        with self._lock:
            data = self._load_raw()
            return self._hydrate_state(data)

    def add_folder(self, folder_path: str, name: str = "") -> dict[str, Any]:
        raw_path = folder_path.strip()
        if not raw_path:
            raise ValueError("文件夹路径不能为空")
        resolved = Path(raw_path).expanduser().resolve()
        if not resolved.is_dir():
            raise ValueError(f"文件夹不存在或无法访问：{resolved}")

        with self._lock:
            data = self._load_raw()
            existing = next(
                (f for f in data["folders"] if str(f.get("path")) == str(resolved)),
                None,
            )
            if existing is not None:
                if name.strip():
                    existing["name"] = name.strip()[:80]
                self._scan_folder_into(data, existing)
                self._save_raw(data)
                return self._hydrate_state(data)

            folder = {
                "id": f"fld_{uuid.uuid4().hex[:10]}",
                "name": (name.strip() or resolved.name or str(resolved))[:80],
                "path": str(resolved),
                "created_at": datetime.now(UTC).isoformat(),
            }
            data["folders"].append(folder)
            self._scan_folder_into(data, folder)
            self._save_raw(data)
            return self._hydrate_state(data)

    def remove_folder(self, folder_id: str) -> dict[str, Any] | None:
        """Unlink a folder from Organon without touching any local files on disk."""
        with self._lock:
            data = self._load_raw()
            before = len(data["folders"])
            data["folders"] = [f for f in data["folders"] if str(f.get("id")) != folder_id]
            if len(data["folders"]) == before:
                return None
            data["items"] = [it for it in data["items"] if str(it.get("folder_id")) != folder_id]
            self._save_raw(data)
            return self._hydrate_state(data)

    def refresh_all(self) -> dict[str, Any]:
        with self._lock:
            data = self._load_raw()
            for folder in data["folders"]:
                self._scan_folder_into(data, folder)
            self._save_raw(data)
            return self._hydrate_state(data)

    def rename_item(self, item_id: str, display_name: str) -> dict[str, Any] | None:
        cleaned = display_name.strip()
        if not cleaned:
            raise ValueError("名称不能为空")
        with self._lock:
            data = self._load_raw()
            target = next((it for it in data["items"] if str(it.get("id")) == item_id), None)
            if target is None:
                return None
            target["display_name"] = cleaned[:160]
            self._save_raw(data)
            state = self._hydrate_state(data)
            return next((it for it in state["items"] if it["id"] == item_id), None)

    def get_item_with_path(self, item_id: str) -> tuple[dict[str, Any], Path] | None:
        with self._lock:
            data = self._load_raw()
            target = next((it for it in data["items"] if str(it.get("id")) == item_id), None)
            if target is None:
                return None
            item_copy = dict(target)

        fp = Path(str(item_copy.get("file_path", "")))
        if not fp.is_file():
            raise LibraryFileMissingError(
                f"文件已失效：原路径文件不存在或已被移动（{fp}）"
            )
        return item_copy, fp

    def get_item_content(self, item_id: str) -> dict[str, Any] | None:
        res = self.get_item_with_path(item_id)
        if res is None:
            return None
        item, fp = res
        ext = fp.suffix.lower()
        title = str(item.get("display_name") or fp.stem)

        markdown = ""
        toc: list[dict[str, Any]] = []
        page_count = 1
        parser_type = ext.lstrip(".") or "file"

        if ext in {".md", ".markdown", ".txt"}:
            parsed = default_parser_registry.get("pymupdf").parse(fp, title=title)
            markdown = parsed.markdown
            toc = [asdict(t) for t in parsed.toc]
            page_count = parsed.page_count
            parser_type = parsed.parser_type
        elif ext in {".epub", ".azw3", ".mobi"}:
            parsed = default_parser_registry.get("pymupdf").parse(fp, title=title)
            markdown = parsed.markdown
            toc = [asdict(t) for t in parsed.toc]
            page_count = parsed.page_count
            parser_type = parsed.parser_type
        elif ext == ".pdf":
            try:
                parsed = default_parser_registry.get("pymupdf").parse(fp, title=title)
                markdown = parsed.markdown
                toc = [asdict(t) for t in parsed.toc]
                page_count = parsed.page_count
                parser_type = parsed.parser_type
            except Exception:
                markdown = ""
                toc = []
                page_count = 1

        return {
            "id": str(item["id"]),
            "title": title,
            "file_ext": ext,
            "file_path": str(fp),
            "parser_type": parser_type,
            "page_count": page_count,
            "chunk_count": 0,
            "toc": toc,
            "has_original_file": True,
            "original_url": f"/api/library/items/{item['id']}/file",
            "markdown": markdown,
        }
