"""API endpoint to prepare right-terminal PTY tasks for native CLI agents."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from organon.routers.settings import load_settings
from organon.services.cli_terminal_service import CLITerminalService
from organon.ws.terminal import get_terminal_runtime_status

router = APIRouter(prefix="/api/cli", tags=["cli-terminal"])


class PrepareCLITaskRequest(BaseModel):
    task_kind: Literal["outline", "chapter", "block_regen", "block_insert", "questions"]
    course_id: str
    chapter_id: str | None = None
    block_id: str | None = None
    params: dict[str, Any] = Field(default_factory=dict)
    cli_override: str | None = None


@router.post("/prepare-task")
async def prepare_cli_task(
    payload: PrepareCLITaskRequest, request: Request
) -> dict[str, Any]:
    term_status = get_terminal_runtime_status(request.app)
    if not term_status.get("connected"):
        raise HTTPException(409, "右侧终端尚未连接，请打开终端后重试")
    if term_status.get("busy"):
        proc_name = term_status.get("process") or "未知进程"
        raise HTTPException(
            status_code=409,
            detail=(
                f"当前终端正在运行进程（{proc_name}），无法同时启动其他 CLI。"
                "请等待当前任务完成，或在右侧终端按 Ctrl+C 终止后再试。"
            ),
        )
    svc: CLITerminalService = request.app.state.cli_terminal_service
    settings = load_settings(request.app.state.db)
    try:
        return await svc.prepare_task(
            task_kind=payload.task_kind,
            settings=settings,
            course_id=payload.course_id,
            chapter_id=payload.chapter_id,
            block_id=payload.block_id,
            params=payload.params,
            cli_override=payload.cli_override,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
