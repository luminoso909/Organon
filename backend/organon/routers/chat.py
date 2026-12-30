"""Right-pane companion Chat SSE endpoint."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from organon.routers.settings import load_settings
from organon.services.chat_service import ChatService

router = APIRouter(prefix="/api/chat", tags=["chat"])


class ChatStreamRequest(BaseModel):
    course_id: str | None = None
    messages: list[dict[str, str]]
    references: list[dict[str, Any]] = Field(default_factory=list)
    use_kb: bool = True


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.post("/stream")
async def chat_stream(payload: ChatStreamRequest, request: Request) -> StreamingResponse:
    svc: ChatService = request.app.state.chat_service
    settings = load_settings(request.app.state.db)

    async def event_stream() -> AsyncIterator[str]:
        try:
            async for evt, data in svc.stream_reply(
                settings=settings,
                messages=payload.messages,
                course_id=payload.course_id,
                references=payload.references,
                use_kb=payload.use_kb,
            ):
                yield _sse(evt, data)
        except Exception as exc:
            yield _sse("error", {"message": str(exc)})

    return StreamingResponse(event_stream(), media_type="text/event-stream")
