"""Chapter editing, serial block streaming, block CRUD (edit/delete/insert), and regen."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import aclosing
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from organon.routers.settings import load_settings
from organon.services.chapter_service import ChapterBusyError, ChapterService
from organon.services.course_service import CourseService
from organon.storage.watcher import sync_chapter_file_to_db

router = APIRouter(prefix="/api", tags=["chapters"])

BlockTypeLiteral = Literal["markdown", "code", "interactive"]


class ChapterPatchRequest(BaseModel):
    title: str | None = None
    summary_md: str | None = None


class RegenerateInstructionRequest(BaseModel):
    instruction: str = ""
    block_type: BlockTypeLiteral | None = None
    allowed_block_types: list[BlockTypeLiteral] | None = None
    resume: bool = False


class BlockPatchRequest(BaseModel):
    short_title: str | None = None
    summary: str | None = None
    block_type: BlockTypeLiteral | None = None
    content: str | None = None
    language: str | None = None


class BlockInsertRequest(BaseModel):
    after_ord: int = -1
    block_type: BlockTypeLiteral = "markdown"
    short_title: str = ""
    prompt: str = ""
    mode: Literal["ai", "manual"] = "ai"
    language: str = "python"


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.get("/chapters/{chapter_id}")
async def get_chapter(chapter_id: str, request: Request) -> dict[str, Any]:
    svc: ChapterService = request.app.state.chapter_service
    course_svc: CourseService = request.app.state.course_service
    detail = svc.get_chapter_detail(chapter_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Chapter not found")
    course_svc.require_course_folder(detail["course_id"])
    return detail


@router.post("/chapters/{chapter_id}/refresh")
async def refresh_chapter_from_disk(chapter_id: str, request: Request) -> dict[str, Any]:
    """Force-reload chapter JSON from disk into SQLite (safe mid-CLI generation)."""
    svc: ChapterService = request.app.state.chapter_service
    course_svc: CourseService = request.app.state.course_service
    course_fs = request.app.state.course_fs
    db = request.app.state.db

    detail = svc.get_chapter_detail(chapter_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Chapter not found")
    course = course_svc.require_course_folder(detail["course_id"])

    ch_file = course_fs.find_chapter_file(course["slug"], chapter_id)
    synced_from_disk = False
    writing_in_progress = False

    if ch_file is not None and ch_file.is_file():
        try:
            synced_id = sync_chapter_file_to_db(
                db, ch_file, course_fs=course_fs, expected_id=chapter_id
            )
            if synced_id:
                svc.audit_chapter_blocks(chapter_id)
                synced_from_disk = True
        except (json.JSONDecodeError, UnicodeDecodeError):
            writing_in_progress = True

    fresh = svc.get_chapter_detail(chapter_id) or detail
    block_count = len(fresh.get("blocks", []))
    if writing_in_progress:
        msg = f"检测到章节文件正在写入中，请稍后再试（当前已载入 {block_count} 块）"
    elif synced_from_disk:
        msg = f"已从本地磁盘同步最新内容（共 {block_count} 块）"
    else:
        msg = (
            f"已重新载入本章（共 {block_count} 块；磁盘暂无更新文件）"
            if block_count > 0
            else "暂未检测到磁盘写入的新内容，CLI 若仍在运行请稍后再点刷新"
        )

    return {
        "chapter": fresh,
        "synced_from_disk": synced_from_disk,
        "writing_in_progress": writing_in_progress,
        "block_count": block_count,
        "message": msg,
    }


@router.patch("/chapters/{chapter_id}")
async def patch_chapter(
    chapter_id: str, payload: ChapterPatchRequest, request: Request
) -> dict[str, Any]:
    svc: CourseService = request.app.state.course_service
    updated = svc.update_chapter(
        chapter_id, title=payload.title, summary_md=payload.summary_md
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Chapter not found")
    return updated


@router.post("/chapters/{chapter_id}/summary/regenerate")
async def regenerate_chapter_summary(
    chapter_id: str, payload: RegenerateInstructionRequest, request: Request
) -> dict[str, Any]:
    svc: CourseService = request.app.state.course_service
    settings = load_settings(request.app.state.db)
    try:
        updated = await svc.regenerate_chapter_summary(
            chapter_id, settings=settings, instruction=payload.instruction
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="Chapter not found")
    return updated


async def _chapter_events(
    chapter_id: str, payload: RegenerateInstructionRequest, request: Request
) -> AsyncIterator[AsyncIterator[str]]:
    svc: ChapterService = request.app.state.chapter_service
    settings = load_settings(request.app.state.db)
    # Keep the generator under request cleanup even if the first send is cancelled.
    async with aclosing(svc.generate_chapter_stream(
        chapter_id,
        settings,
        instruction=payload.instruction,
        allowed_block_types=payload.allowed_block_types,
        resume=payload.resume,
    )) as stream:
        try:
            first = await anext(stream)
        except ChapterBusyError as exc:
            raise HTTPException(409, str(exc)) from exc

        async def event_stream() -> AsyncIterator[str]:
            yield _sse(*first)
            try:
                async for evt, data in stream:
                    yield _sse(evt, data)
            except Exception as exc:
                yield _sse("error", {"message": str(exc)})

        yield event_stream()


@router.delete("/chapters/{chapter_id}/content")
async def clear_chapter_content(
    chapter_id: str, request: Request
) -> dict[str, Any]:
    svc: ChapterService = request.app.state.chapter_service
    try:
        updated = svc.clear_chapter_content(chapter_id)
    except ChapterBusyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="Chapter not found")
    return {"cleared": True, "chapter": updated}


@router.post("/chapters/{chapter_id}/generate")
async def generate_chapter(
    events: Annotated[AsyncIterator[str], Depends(_chapter_events)],
) -> StreamingResponse:
    return StreamingResponse(events, media_type="text/event-stream")


@router.post("/chapters/{chapter_id}/blocks/insert")
async def insert_block(
    chapter_id: str, payload: BlockInsertRequest, request: Request
) -> StreamingResponse:
    svc: ChapterService = request.app.state.chapter_service
    settings = load_settings(request.app.state.db)

    async def event_stream() -> AsyncIterator[str]:
        try:
            async for evt, data in svc.insert_block_stream(
                chapter_id=chapter_id,
                settings=settings,
                after_ord=payload.after_ord,
                block_type=payload.block_type,
                prompt_text=payload.prompt,
                short_title=payload.short_title,
                mode=payload.mode,
                language=payload.language,
            ):
                yield _sse(evt, data)
        except Exception as exc:
            yield _sse("error", {"message": str(exc)})

    return StreamingResponse(event_stream(), media_type="text/event-stream")


@router.patch("/blocks/{block_id}")
async def patch_block(
    block_id: str, payload: BlockPatchRequest, request: Request
) -> dict[str, Any]:
    svc: ChapterService = request.app.state.chapter_service
    updated = svc.update_block(
        block_id=block_id,
        short_title=payload.short_title,
        summary=payload.summary,
        block_type=payload.block_type,
        content=payload.content,
        language=payload.language,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Block not found")
    return updated


@router.delete("/blocks/{block_id}")
async def delete_block(block_id: str, request: Request) -> dict[str, Any]:
    svc: ChapterService = request.app.state.chapter_service
    updated_chapter = svc.delete_block(block_id)
    if updated_chapter is None:
        raise HTTPException(status_code=404, detail="Block not found")
    return {"deleted": True, "chapter": updated_chapter}


@router.post("/blocks/{block_id}/regenerate")
async def regenerate_block(
    block_id: str, payload: RegenerateInstructionRequest, request: Request
) -> StreamingResponse:
    svc: ChapterService = request.app.state.chapter_service
    settings = load_settings(request.app.state.db)

    async def event_stream() -> AsyncIterator[str]:
        try:
            async for evt, data in svc.regenerate_block_stream(
                block_id=block_id,
                settings=settings,
                instruction=payload.instruction,
                target_block_type=payload.block_type,
            ):
                yield _sse(evt, data)
        except Exception as exc:
            yield _sse("error", {"message": str(exc)})

    return StreamingResponse(event_stream(), media_type="text/event-stream")
