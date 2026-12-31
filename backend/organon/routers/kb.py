"""Global Knowledge Base & Category management REST endpoints."""

from __future__ import annotations

import mimetypes
import sqlite3
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from organon.kb.retriever import KBService
from organon.routers.settings import load_settings

router = APIRouter(prefix="/api/kb", tags=["kb"])


class CategoryCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    description: str = ""


class CategoryPatchRequest(BaseModel):
    name: str | None = None
    description: str | None = None


class DocumentCategoryPatchRequest(BaseModel):
    category_id: str | None = None


class KBSearchRequest(BaseModel):
    query: str
    category_ids: list[str] | None = None
    top_k: int = Field(default=8, ge=1, le=30)


@router.get("/categories")
async def list_categories(request: Request) -> list[dict[str, object]]:
    kb: KBService = request.app.state.kb
    return kb.list_categories()


@router.post("/categories")
async def create_category(
    payload: CategoryCreateRequest, request: Request
) -> dict[str, object]:
    kb: KBService = request.app.state.kb
    try:
        return kb.create_category(payload.name, payload.description)
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="该类别名称已存在") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.patch("/categories/{category_id}")
async def patch_category(
    category_id: str, payload: CategoryPatchRequest, request: Request
) -> dict[str, object]:
    kb: KBService = request.app.state.kb
    try:
        updated = kb.update_category(
            category_id, name=payload.name, description=payload.description
        )
    except sqlite3.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="该类别名称已存在") from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="Category not found")
    return updated


@router.delete("/categories/{category_id}")
async def delete_category(category_id: str, request: Request) -> dict[str, bool]:
    kb: KBService = request.app.state.kb
    if not kb.delete_category(category_id):
        raise HTTPException(status_code=404, detail="Category not found")
    return {"deleted": True}


@router.post("/upload")
async def upload_document(
    request: Request,
    file: Annotated[UploadFile, File()],
    title: Annotated[str | None, Form()] = None,
    parser_type: Annotated[str, Form()] = "pymupdf",
    category_id: Annotated[str | None, Form()] = None,
) -> dict[str, object]:
    kb: KBService = request.app.state.kb
    settings = load_settings(request.app.state.db)
    resolved_cat = category_id.strip() if category_id and category_id.strip() else None
    try:
        return await kb.ingest_bytes(
            filename=file.filename or "document.pdf",
            content=file.file,
            embedding_cfg=settings.models.embedding,
            title=title.strip() if title and title.strip() else None,
            parser_type=parser_type,
            category_id=resolved_cat,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/documents")
async def list_documents(
    request: Request,
    category_id: str | None = Query(default=None),
) -> list[dict[str, object]]:
    kb: KBService = request.app.state.kb
    return kb.list_documents(category_id=category_id)


@router.get("/documents/{doc_id}")
async def get_document(doc_id: str, request: Request) -> dict[str, object]:
    kb: KBService = request.app.state.kb
    doc = kb.get_document(doc_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="Document not found")
    return doc


@router.get("/documents/{doc_id}/content")
async def get_document_content(doc_id: str, request: Request) -> dict[str, object]:
    kb: KBService = request.app.state.kb
    content = kb.get_document_content(doc_id)
    if content is None:
        raise HTTPException(status_code=404, detail="Document not found")
    return content


@router.get("/documents/{doc_id}/file")
async def get_document_file(doc_id: str, request: Request) -> FileResponse:
    kb: KBService = request.app.state.kb
    res = kb.get_document_file_path(doc_id)
    if res is None:
        raise HTTPException(status_code=404, detail="Document not found")
    doc, file_path = res
    if file_path is None or not file_path.is_file():
        raise HTTPException(status_code=404, detail="Original document file not found")
    ext = file_path.suffix.lower()
    if ext == ".pdf":
        media_type = "application/pdf"
    elif ext in {".md", ".markdown", ".txt"}:
        media_type = "text/plain; charset=utf-8"
    elif ext == ".epub":
        media_type = "application/epub+zip"
    else:
        media_type = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
    safe_name = quote(f"{doc['title']}{ext}")
    return FileResponse(
        path=str(file_path),
        media_type=media_type,
        headers={"Content-Disposition": f"inline; filename*=UTF-8''{safe_name}"},
    )


@router.patch("/documents/{doc_id}/category")
async def patch_document_category(
    doc_id: str, payload: DocumentCategoryPatchRequest, request: Request
) -> dict[str, object]:
    kb: KBService = request.app.state.kb
    try:
        updated = kb.assign_document_category(doc_id, payload.category_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="Document not found")
    return updated


@router.delete("/documents/{doc_id}")
async def delete_document(doc_id: str, request: Request) -> dict[str, bool]:
    kb: KBService = request.app.state.kb
    ok = kb.delete_document(doc_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Document not found")
    return {"deleted": True}


@router.post("/search")
async def search_kb(payload: KBSearchRequest, request: Request) -> dict[str, object]:
    kb: KBService = request.app.state.kb
    settings = load_settings(request.app.state.db)
    hits = await kb.search(
        query=payload.query,
        embedding_cfg=settings.models.embedding,
        category_ids=payload.category_ids,
        top_k=payload.top_k,
    )
    return {"query": payload.query, "hits": hits}
