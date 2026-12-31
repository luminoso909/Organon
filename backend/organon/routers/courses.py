"""Courses, outline HITL, and HTML preview endpoints."""

from __future__ import annotations

import json
import threading
import zipfile
from collections.abc import AsyncIterator
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, StreamingResponse
from pydantic import BaseModel, Field

from organon.routers.settings import load_settings
from organon.services.archive_service import (
    ArchiveConflictError,
    archive_course_to_zip,
    delete_archived_course,
    list_archived_courses,
    restore_archived_course,
)
from organon.services.course_service import CourseService

router = APIRouter(prefix="/api/courses", tags=["courses"])


CourseDifficulty = Literal["beginner", "intermediate", "research"]


class CourseCreateRequest(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    brief: str = ""
    mounted_category_ids: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    difficulty: CourseDifficulty = "intermediate"
    settings: dict[str, Any] = Field(default_factory=dict)


class CoursePatchRequest(BaseModel):
    title: str | None = None
    brief: str | None = None
    overview_md: str | None = None
    mounted_category_ids: list[str] | None = None
    tags: list[str] | None = None
    difficulty: CourseDifficulty | None = None
    settings: dict[str, Any] | None = None


class OutlineGenerateRequest(BaseModel):
    existing_content: Literal["preserve", "reset"] | None = None
    instruction: str = ""
    enable_web_search: bool = False


def _sse_format(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.get("")
async def list_courses(request: Request) -> list[dict[str, Any]]:
    svc: CourseService = request.app.state.course_service
    return svc.list_courses()


@router.post("")
async def create_course(payload: CourseCreateRequest, request: Request) -> dict[str, Any]:
    svc: CourseService = request.app.state.course_service
    return svc.create_course(
        title=payload.title,
        brief=payload.brief,
        mounted_category_ids=payload.mounted_category_ids,
        tags=payload.tags,
        difficulty=payload.difficulty,
        settings=payload.settings,
    )


_archive_lock = threading.Lock()


@router.get("/archives")
def list_course_archives(request: Request) -> list[dict[str, Any]]:
    return list_archived_courses(request.app.state.config.archives_dir)


@router.post("/archives/{filename}/restore")
def restore_course_archive(filename: str, request: Request) -> dict[str, Any]:
    try:
        with _archive_lock:
            return restore_archived_course(
                filename,
                archives_dir=request.app.state.config.archives_dir,
                db=request.app.state.db,
                course_service=request.app.state.course_service,
                question_service=request.app.state.question_service,
                course_fs=request.app.state.course_fs,
            )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except zipfile.BadZipFile as exc:
        raise HTTPException(400, "归档文件损坏") from exc
    except ArchiveConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/archives/{filename}")
def delete_course_archive(filename: str, request: Request) -> dict[str, bool]:
    try:
        with _archive_lock:
            ok = delete_archived_course(
                filename, archives_dir=request.app.state.config.archives_dir
            )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not ok:
        raise HTTPException(status_code=404, detail="归档文件不存在")
    return {"deleted": True}


@router.post("/{course_id}/archive")
def archive_course(course_id: str, request: Request) -> dict[str, Any]:
    try:
        with _archive_lock:
            return archive_course_to_zip(
                course_id,
                archives_dir=request.app.state.config.archives_dir,
                course_service=request.app.state.course_service,
                question_service=request.app.state.question_service,
                idea_service=request.app.state.idea_service,
                course_fs=request.app.state.course_fs,
            )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/{course_id}")
async def get_course(course_id: str, request: Request) -> dict[str, Any]:
    svc: CourseService = request.app.state.course_service
    course = svc.get_course(course_id)
    if course is None:
        raise HTTPException(status_code=404, detail="Course not found")
    return course


@router.patch("/{course_id}")
async def patch_course(
    course_id: str, payload: CoursePatchRequest, request: Request
) -> dict[str, Any]:
    svc: CourseService = request.app.state.course_service
    updated = svc.update_course(course_id, payload.model_dump(exclude_unset=True))
    if updated is None:
        raise HTTPException(status_code=404, detail="Course not found")
    return updated


@router.delete("/{course_id}")
async def delete_course(course_id: str, request: Request) -> dict[str, bool]:
    svc: CourseService = request.app.state.course_service
    if not svc.delete_course(course_id):
        raise HTTPException(status_code=404, detail="Course not found")
    return {"deleted": True}


@router.post("/{course_id}/outline/generate")
async def generate_outline(
    course_id: str, payload: OutlineGenerateRequest, request: Request
) -> StreamingResponse:
    svc: CourseService = request.app.state.course_service
    course = svc.require_course_folder(course_id)
    if course["outline_protected"] and not payload.existing_content:
        raise HTTPException(409, "课程已有正文、题库或批注，请先选择保留或重置")
    if payload.existing_content != "preserve" and any(
        ch["status"] == "generating" for ch in course["chapters"]
    ):
        raise HTTPException(409, "章节正在生成，暂时无法重置大纲")
    settings = load_settings(request.app.state.db)

    async def event_stream() -> AsyncIterator[str]:
        try:
            async for evt, data in svc.generate_outline_stream(
                course_id=course_id,
                settings=settings,
                instruction=payload.instruction,
                enable_web_search=payload.enable_web_search,
                existing_content=payload.existing_content,
            ):
                yield _sse_format(evt, data)
        except Exception as exc:
            yield _sse_format("error", {"message": str(exc)})

    return StreamingResponse(event_stream(), media_type="text/event-stream")


@router.post("/{course_id}/outline/confirm")
async def confirm_outline(course_id: str, request: Request) -> dict[str, Any]:
    svc: CourseService = request.app.state.course_service
    updated = svc.confirm_outline(course_id)
    if updated is None:
        raise HTTPException(status_code=404, detail="Course not found")
    return updated


@router.get("/{course_id}/html/{filename}", response_class=HTMLResponse)
async def get_course_html(
    course_id: str,
    filename: str,
    request: Request,
    chapter_id: str | None = None,
) -> HTMLResponse:
    svc: CourseService = request.app.state.course_service
    course = svc.get_course(course_id)
    if course is None:
        raise HTTPException(status_code=404, detail="Course not found")

    resolved_ch_id, resolved_ch_num = svc.html_owner(course, filename, chapter_id)
    content = request.app.state.course_fs.read_html(
        course["slug"],
        filename,
        chapter_number=resolved_ch_num,
        chapter_id=resolved_ch_id,
    )
    if content is None:
        raise HTTPException(status_code=404, detail="HTML file not found")
    return HTMLResponse(
        content=content,
        headers={"Content-Security-Policy": "sandbox allow-scripts allow-forms allow-downloads;"},
    )
