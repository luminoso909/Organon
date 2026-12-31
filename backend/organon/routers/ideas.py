"""Idea annotations REST endpoints."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel

from organon.services.idea_service import IdeaService

router = APIRouter(prefix="/api", tags=["ideas"])


class IdeaCreateRequest(BaseModel):
    source_type: Literal["document", "chat", "pdf", "webpage", "question"] = "document"
    chapter_id: str | None = None
    block_id: str | None = None
    anchor: dict[str, Any] | None = None
    quote_text: str = ""
    content_md: str = ""


class IdeaPatchRequest(BaseModel):
    content_md: str


@router.get("/ideas")
async def list_all_ideas(
    request: Request,
    course_id: str | None = Query(default=None),
    source_type: str | None = Query(default=None),
) -> list[dict[str, Any]]:
    svc: IdeaService = request.app.state.idea_service
    return svc.list_all_ideas(course_id=course_id, source_type=source_type)


@router.get("/courses/{course_id}/ideas")
async def list_ideas(
    course_id: str,
    request: Request,
    chapter_id: str | None = Query(default=None),
) -> list[dict[str, Any]]:
    svc: IdeaService = request.app.state.idea_service
    return svc.list_ideas(course_id, chapter_id=chapter_id)


@router.post("/courses/{course_id}/ideas")
async def create_idea(
    course_id: str, payload: IdeaCreateRequest, request: Request
) -> dict[str, Any]:
    svc: IdeaService = request.app.state.idea_service
    return svc.create_idea(
        course_id=course_id,
        source_type=payload.source_type,
        quote_text=payload.quote_text,
        content_md=payload.content_md,
        chapter_id=payload.chapter_id,
        block_id=payload.block_id,
        anchor=payload.anchor,
    )


@router.patch("/ideas/{idea_id}")
async def patch_idea(
    idea_id: str, payload: IdeaPatchRequest, request: Request
) -> dict[str, Any]:
    svc: IdeaService = request.app.state.idea_service
    updated = svc.update_idea(idea_id, payload.content_md)
    if updated is None:
        raise HTTPException(status_code=404, detail="Idea not found")
    return updated


@router.delete("/ideas/{idea_id}")
async def delete_idea(idea_id: str, request: Request) -> dict[str, bool]:
    svc: IdeaService = request.app.state.idea_service
    if not svc.delete_idea(idea_id):
        raise HTTPException(status_code=404, detail="Idea not found")
    return {"deleted": True}
