"""Global Knowledge Base & Category management REST endpoints."""

from __future__ import annotations

import asyncio
import ipaddress
import mimetypes
import re
import socket
import sqlite3
from typing import Annotated
from urllib.parse import quote, urlparse

import httpx
from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from organon.kb.parser import html_to_markdown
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
    top_k: int | None = Field(default=None, ge=1, le=30)


class ImportWebpageRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2000)
    category_id: str | None = None
    title: str = ""


async def _fetch_webpage(raw_url: str) -> str:
    url = httpx.URL(raw_url.strip())
    for _ in range(6):
        if url.scheme not in {"http", "https"} or not url.host or url.userinfo:
            raise ValueError("请输入合法的 http:// 或 https:// 网页地址")
        host = url.raw_host.decode("ascii")
        if host.rstrip(".").endswith((".local", ".localhost")) or "%" in host:
            raise ValueError("安全限制：仅允许访问公网网页")
        records = await asyncio.get_running_loop().getaddrinfo(
            host, url.port or (443 if url.scheme == "https" else 80), type=socket.SOCK_STREAM
        )
        addresses = [ipaddress.ip_address(row[4][0]) for row in records]
        if not addresses or any(not ip.is_global or ip.is_multicast for ip in addresses):
            raise ValueError("安全限制：仅允许访问公网网页")
        # Pin the checked address per hop, retaining the original Host and TLS identity.
        headers = {
            "Host": url.netloc.decode("ascii"), "Accept-Encoding": "identity",
            "User-Agent": "Organon/1.1 (+local-learning-workbench)",
        }
        async with httpx.AsyncClient(trust_env=False, timeout=15) as client:
            async with client.stream(
                "GET", url.copy_with(host=str(addresses[0])), headers=headers,
                extensions={"sni_hostname": host},
            ) as resp:
                if resp.has_redirect_location:
                    url = url.join(resp.headers["location"])
                    continue
                resp.raise_for_status()
                mime = resp.headers.get("content-type", "").split(";")[0].strip().lower()
                if mime not in {"text/html", "application/xhtml+xml", "text/plain"}:
                    raise ValueError("仅支持网页或纯文本")
                if resp.headers.get("content-encoding", "identity").lower() != "identity":
                    raise ValueError("网页未按要求返回未压缩正文")
                data = bytearray()
                async for chunk in resp.aiter_raw():
                    if len(data) + len(chunk) > 8 * 1024 * 1024:
                        raise ValueError("网页正文超过 8 MB")
                    data.extend(chunk)
                return data.decode(resp.encoding or "utf-8", errors="replace")
    raise ValueError("网页重定向次数过多")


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
            mineru_enabled=settings.rag.mineru_enabled,
            mineru_command=settings.rag.mineru_command,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/import-url")
async def import_webpage(
    payload: ImportWebpageRequest, request: Request
) -> dict[str, object]:
    """Fetch a public webpage, extract clean Markdown, archive locally & index into RAG."""
    kb: KBService = request.app.state.kb
    settings = load_settings(request.app.state.db)
    try:
        url = payload.url.strip()
        async with asyncio.timeout(30):
            raw_html = await _fetch_webpage(url)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"抓取网页失败：{exc}") from exc

    extracted_title, body_md = html_to_markdown(raw_html)
    if not body_md.strip():
        raise HTTPException(status_code=400, detail="未能从该网页提取到有效正文内容")

    final_title = payload.title.strip() or extracted_title or urlparse(url).hostname or "归档网页"
    archived_md = f"# {final_title}\n\n> 来源网页：{url}\n\n{body_md}\n"
    safe_stem = re.sub(r"[^a-zA-Z0-9_-]+", "_", final_title)[:40].strip("_") or "webpage"
    resolved_cat = (
        payload.category_id.strip()
        if payload.category_id and payload.category_id.strip()
        else None
    )
    try:
        return await kb.ingest_bytes(
            filename=f"{safe_stem}.md",
            content=archived_md.encode("utf-8"),
            embedding_cfg=settings.models.embedding,
            title=final_title,
            parser_type="pymupdf",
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
        top_k=payload.top_k if payload.top_k is not None else settings.rag.top_k,
        enable_doc_diversity=settings.rag.enable_doc_diversity,
    )
    return {"query": payload.query, "hits": hits}
