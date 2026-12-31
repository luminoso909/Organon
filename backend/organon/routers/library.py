"""Read-only local Library endpoints (folder linking, flat listing, rename, preview)."""

from __future__ import annotations

import asyncio
import mimetypes
import os
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from organon.routers.fs_sync import _open_in_os_file_manager
from organon.services.library_service import LibraryFileMissingError, LibraryService

router = APIRouter(prefix="/api/library", tags=["library"])


class AddLibraryFolderRequest(BaseModel):
    path: str = Field(min_length=1)
    name: str = ""


class RenameLibraryItemRequest(BaseModel):
    display_name: str = Field(min_length=1, max_length=160)


@router.get("")
async def get_library(request: Request) -> dict[str, object]:
    svc: LibraryService = request.app.state.library_service
    return await asyncio.to_thread(svc.list_state)


@router.post("/folders")
async def add_library_folder(
    payload: AddLibraryFolderRequest, request: Request
) -> dict[str, object]:
    svc: LibraryService = request.app.state.library_service
    try:
        return await asyncio.to_thread(svc.add_folder, payload.path, payload.name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/folders/{folder_id}")
async def remove_library_folder(folder_id: str, request: Request) -> dict[str, object]:
    svc: LibraryService = request.app.state.library_service
    state = await asyncio.to_thread(svc.remove_folder, folder_id)
    if state is None:
        raise HTTPException(status_code=404, detail="未找到该链接文件夹")
    return state


@router.post("/refresh")
async def refresh_library(request: Request) -> dict[str, object]:
    svc: LibraryService = request.app.state.library_service
    return await asyncio.to_thread(svc.refresh_all)


@router.patch("/items/{item_id}")
async def rename_library_item(
    item_id: str, payload: RenameLibraryItemRequest, request: Request
) -> dict[str, object]:
    svc: LibraryService = request.app.state.library_service
    try:
        updated = await asyncio.to_thread(svc.rename_item, item_id, payload.display_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="资料条目不存在")
    return updated


@router.get("/items/{item_id}/content")
async def get_library_item_content(item_id: str, request: Request) -> dict[str, object]:
    svc: LibraryService = request.app.state.library_service
    try:
        content = await asyncio.to_thread(svc.get_item_content, item_id)
    except LibraryFileMissingError as exc:
        raise HTTPException(status_code=410, detail=str(exc)) from exc
    if content is None:
        raise HTTPException(status_code=404, detail="资料条目不存在")
    return content


@router.get("/items/{item_id}/file")
async def get_library_item_file(item_id: str, request: Request) -> FileResponse:
    svc: LibraryService = request.app.state.library_service
    try:
        res = await asyncio.to_thread(svc.get_item_with_path, item_id)
    except LibraryFileMissingError as exc:
        raise HTTPException(status_code=410, detail=str(exc)) from exc
    if res is None:
        raise HTTPException(status_code=404, detail="资料条目不存在")
    item, fp = res
    ext = fp.suffix.lower()
    if ext == ".pdf":
        media_type = "application/pdf"
    elif ext in {".md", ".markdown", ".txt"}:
        media_type = "text/plain; charset=utf-8"
    elif ext == ".epub":
        media_type = "application/epub+zip"
    else:
        media_type = mimetypes.guess_type(str(fp))[0] or "application/octet-stream"
    title = str(item.get("display_name") or fp.stem)
    safe_name = quote(f"{title}{ext}")
    return FileResponse(
        path=str(fp),
        media_type=media_type,
        headers={"Content-Disposition": f"inline; filename*=UTF-8''{safe_name}"},
    )


@router.post("/items/{item_id}/open-folder")
async def open_library_item_folder(item_id: str, request: Request) -> dict[str, object]:
    svc: LibraryService = request.app.state.library_service
    try:
        res = await asyncio.to_thread(svc.get_item_with_path, item_id)
    except LibraryFileMissingError as exc:
        raise HTTPException(status_code=410, detail=str(exc)) from exc
    if res is None:
        raise HTTPException(status_code=404, detail="资料条目不存在")
    _item, fp = res
    folder = fp.parent
    if not os.environ.get("ORGANON_DISABLE_OS_OPEN"):
        _open_in_os_file_manager(folder)
    return {"ok": True, "path": str(folder)}
