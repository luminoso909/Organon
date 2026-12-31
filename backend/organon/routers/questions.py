"""Practice question bank, chapter generation SSE, review & multi-round endpoints."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal

from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, StreamingResponse
from pydantic import BaseModel, Field

from organon.routers.settings import load_settings
from organon.services.question_service import QuestionService, normalize_question_type

router = APIRouter(prefix="/api", tags=["questions"])

DifficultyLiteral = Literal["easy", "medium", "hard", "expert"]
QuestionTypeLiteral = Literal[
    "choice",
    "calculation",
    "short_answer",
    "essay",
    "interactive",
    "code",
    "proof",
    "feynman",
    "synthesis",
    "problem",
    "creative",
]
QuestionStatusLiteral = Literal["todo", "mastered", "wrong"]


class GenerateQuestionsRequest(BaseModel):
    direction: str = ""
    difficulty: DifficultyLiteral = "medium"
    count: int = Field(default=10, ge=1, le=30)
    question_types: list[QuestionTypeLiteral] = Field(
        default_factory=lambda: ["choice", "calculation", "short_answer"]
    )
    replace_round_number: int | None = Field(default=None, ge=1)


class PracticeSaveRequest(BaseModel):
    user_answer: str | None = None
    choice_selected: list[str] | None = None
    choice_checked: bool | None = None
    choice_sub_index: int | None = Field(default=None, ge=0)


class PracticeEvaluateRequest(BaseModel):
    user_answer: str = ""


class FeynmanTurnRequest(BaseModel):
    explanation: str = ""
    reset: bool = False


class QuestionPatchRequest(BaseModel):
    status: QuestionStatusLiteral | None = None
    flagged: bool | None = None
    answer_revealed: bool | None = None
    idea_md: str | None = None
    title: str | None = None
    difficulty: DifficultyLiteral | None = None
    question_type: QuestionTypeLiteral | None = None
    knowledge_points: list[str] | None = None
    stem_md: str | None = None
    answer_md: str | None = None
    interactive_html: str | None = None


class RegenerateQuestionRequest(BaseModel):
    instruction: str = ""
    difficulty: DifficultyLiteral | None = None
    question_type: QuestionTypeLiteral | None = None


class ExportQuestionsRequest(BaseModel):
    scope: Literal["single", "selected", "round", "chapter", "all"] = "all"
    question_id: str | None = None
    question_ids: list[str] | None = None
    course_id: str | None = None
    chapter_id: str | None = None
    round_number: int | None = None
    include_answers: bool = True
    include_ideas: bool = True


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.get("/questions")
async def list_questions(
    request: Request,
    course_id: str | None = None,
    chapter_id: str | None = None,
    round_number: int | None = None,
    difficulty: str | None = None,
    question_type: str | None = None,
    status: str | None = None,
    flagged: bool | None = None,
    keyword: str | None = None,
) -> list[dict[str, Any]]:
    svc: QuestionService = request.app.state.question_service
    return svc.list_questions(
        course_id=course_id,
        chapter_id=chapter_id,
        round_number=round_number,
        difficulty=difficulty,
        question_type=question_type,
        status=status,
        flagged=flagged,
        keyword=keyword,
    )


@router.post("/questions/refresh")
async def refresh_questions_from_disk(request: Request) -> dict[str, Any]:
    svc: QuestionService = request.app.state.question_service
    return await asyncio.to_thread(svc.refresh_from_disk)


@router.post("/questions/export")
async def export_questions_markdown(
    payload: ExportQuestionsRequest, request: Request
) -> dict[str, Any]:
    svc: QuestionService = request.app.state.question_service
    try:
        return svc.export_questions_markdown(**payload.model_dump())
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/chapters/{chapter_id}/questions/rounds")
async def list_chapter_question_rounds(
    chapter_id: str, request: Request
) -> list[dict[str, Any]]:
    svc: QuestionService = request.app.state.question_service
    return svc.get_chapter_rounds_summary(chapter_id)


@router.post("/chapters/{chapter_id}/questions/generate")
async def generate_chapter_questions(
    chapter_id: str, payload: GenerateQuestionsRequest, request: Request
) -> StreamingResponse:
    svc: QuestionService = request.app.state.question_service
    detail = svc.chapter_service.get_chapter_detail(chapter_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="Chapter not found")
    if not detail.get("blocks"):
        raise HTTPException(
            status_code=400,
            detail="必须先生成本章文档才能生成练习题",
        )
    settings = load_settings(request.app.state.db)

    async def event_stream() -> AsyncIterator[str]:
        try:
            async for evt, data in svc.generate_chapter_questions_stream(
                chapter_id=chapter_id,
                settings=settings,
                direction=payload.direction,
                difficulty_tier=payload.difficulty,
                count=payload.count,
                question_types=list(payload.question_types),
                replace_round_number=payload.replace_round_number,
            ):
                yield _sse(evt, data)
        except Exception as exc:
            yield _sse("error", {"message": str(exc)})

    return StreamingResponse(event_stream(), media_type="text/event-stream")


@router.delete("/chapters/{chapter_id}/questions/rounds/{round_number}")
async def delete_chapter_question_round(
    chapter_id: str, round_number: int, request: Request
) -> dict[str, Any]:
    svc: QuestionService = request.app.state.question_service
    return svc.delete_round(chapter_id, round_number)


@router.get("/questions/{question_id}")
async def get_question(question_id: str, request: Request) -> dict[str, Any]:
    svc: QuestionService = request.app.state.question_service
    item = svc.get_question(question_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Question not found")
    return item


@router.get("/questions/{question_id}/html", response_class=HTMLResponse)
async def get_question_html(question_id: str, request: Request) -> HTMLResponse:
    svc: QuestionService = request.app.state.question_service
    html = svc.get_question_html(question_id)
    if html is None:
        raise HTTPException(status_code=404, detail="Question interactive HTML not found")
    return HTMLResponse(
        content=html,
        headers={"Content-Security-Policy": "sandbox allow-scripts allow-forms allow-downloads;"},
    )


@router.patch("/questions/{question_id}")
async def patch_question(
    question_id: str, payload: QuestionPatchRequest, request: Request
) -> dict[str, Any]:
    svc: QuestionService = request.app.state.question_service
    updated = svc.update_question(
        question_id,
        status=payload.status,
        flagged=payload.flagged,
        answer_revealed=payload.answer_revealed,
        idea_md=payload.idea_md,
        title=payload.title,
        difficulty=payload.difficulty,
        question_type=(
            normalize_question_type(payload.question_type)
            if payload.question_type is not None
            else None
        ),
        knowledge_points=payload.knowledge_points,
        stem_md=payload.stem_md,
        answer_md=payload.answer_md,
        interactive_html=payload.interactive_html,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Question not found")
    return updated


@router.post("/questions/{question_id}/regenerate")
async def regenerate_single_question(
    question_id: str, payload: RegenerateQuestionRequest, request: Request
) -> dict[str, Any]:
    svc: QuestionService = request.app.state.question_service
    settings = load_settings(request.app.state.db)
    try:
        updated = await svc.regenerate_question(
            question_id=question_id,
            settings=settings,
            instruction=payload.instruction,
            difficulty=payload.difficulty,
            question_type=(
                normalize_question_type(payload.question_type)
                if payload.question_type is not None
                else None
            ),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="Question not found")
    return updated


@router.delete("/questions/{question_id}")
async def delete_question(question_id: str, request: Request) -> dict[str, Any]:
    svc: QuestionService = request.app.state.question_service
    result = svc.delete_question(question_id)
    if result is None:
        raise HTTPException(status_code=404, detail="Question not found")
    return result


@router.post("/questions/{question_id}/practice/save")
async def save_practice_answer(
    question_id: str, payload: PracticeSaveRequest, request: Request
) -> dict[str, Any]:
    svc: QuestionService = request.app.state.question_service
    try:
        updated = svc.save_practice_state(
            question_id,
            user_answer=payload.user_answer,
            choice_selected=payload.choice_selected,
            choice_checked=payload.choice_checked,
            choice_sub_index=payload.choice_sub_index,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="Question not found")
    return updated


@router.post("/questions/{question_id}/practice/evaluate")
async def evaluate_practice_answer(
    question_id: str, payload: PracticeEvaluateRequest, request: Request
) -> dict[str, Any]:
    svc: QuestionService = request.app.state.question_service
    settings = load_settings(request.app.state.db)
    try:
        updated = await svc.evaluate_practice_answer(
            question_id, settings=settings, user_answer=payload.user_answer
        )
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="Question not found")
    return updated


@router.post("/questions/{question_id}/practice/feynman")
async def submit_feynman_turn(
    question_id: str, payload: FeynmanTurnRequest, request: Request
) -> dict[str, Any]:
    svc: QuestionService = request.app.state.question_service
    settings = load_settings(request.app.state.db)
    try:
        updated = await svc.submit_feynman_turn(
            question_id,
            settings=settings,
            explanation=payload.explanation,
            reset=payload.reset,
        )
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="Question not found")
    return updated


@router.post("/questions/{question_id}/practice/proof-image")
def upload_proof_image(
    question_id: str,
    request: Request,
    file: Annotated[UploadFile, File(...)],
) -> dict[str, Any]:
    svc: QuestionService = request.app.state.question_service
    raw = file.file.read(8 * 1024 * 1024 + 1)
    try:
        updated = svc.upload_proof_image(question_id, file.filename or "proof.png", raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if updated is None:
        raise HTTPException(status_code=404, detail="Question not found")
    return updated


@router.get("/questions/{question_id}/practice/proof-image/{filename}")
async def get_proof_image(
    question_id: str, filename: str, request: Request
) -> FileResponse:
    svc: QuestionService = request.app.state.question_service
    path = svc.get_proof_image_path(question_id, filename)
    if path is None:
        raise HTTPException(status_code=404, detail="Proof image not found")
    return FileResponse(path)


@router.delete("/questions/{question_id}/practice/proof-image/{filename}")
async def delete_proof_image(
    question_id: str, filename: str, request: Request
) -> dict[str, Any]:
    svc: QuestionService = request.app.state.question_service
    updated = svc.delete_proof_image(question_id, filename)
    if updated is None:
        raise HTTPException(status_code=404, detail="Question not found")
    return updated
