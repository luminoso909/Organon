"""FastAPI application factory and single-process entrypoint."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.requests import HTTPConnection

from organon import __version__
from organon.config import AppConfig
from organon.db.connection import Database
from organon.db.schema import init_db
from organon.kb.retriever import KBService
from organon.routers import chapters as chapters_router
from organon.routers import chat as chat_router
from organon.routers import cli_tasks as cli_tasks_router
from organon.routers import courses as courses_router
from organon.routers import fs_sync as fs_sync_router
from organon.routers import ideas as ideas_router
from organon.routers import kb as kb_router
from organon.routers import library as library_router
from organon.routers import questions as questions_router
from organon.routers import settings as settings_router
from organon.services.chapter_service import ChapterBusyError, ChapterService
from organon.services.chat_service import ChatService
from organon.services.cli_terminal_service import CLITerminalService
from organon.services.course_service import CourseService
from organon.services.idea_service import IdeaService
from organon.services.library_service import LibraryService
from organon.services.question_service import PracticeConflict, QuestionService
from organon.storage.course_fs import CourseFS, ResourceDirectoryMissingError
from organon.storage.watcher import WatcherManager
from organon.ws import events as events_ws
from organon.ws import terminal as terminal_ws


def create_app(data_dir: Path | None = None, enable_watcher: bool = True) -> FastAPI:
    cfg = AppConfig.from_env(data_dir=data_dir)
    cfg.ensure_dirs()
    db = Database(cfg.db_path)
    init_db(db)
    # The launch database remembers the selected workspace across restarts.
    launch_db = db
    selected = settings_router.selected_workspace(db)
    if selected is None:
        selected = settings_router.load_settings(db, with_secrets=False).general
    if selected.data_root and Path(selected.data_root).resolve() != cfg.data_dir:
        cfg = AppConfig.from_env(Path(selected.data_root))
        cfg.ensure_dirs()
        db = Database(cfg.db_path)
        init_db(db)
        workspace = settings_router.load_settings(db, with_secrets=False)
        if not workspace.general.data_root:
            workspace.general = selected
            settings_router.save_settings(db, workspace)
    course_fs = CourseFS(cfg.courses_dir)
    kb_service = KBService(db, cfg.kb_dir)
    course_service = CourseService(db, course_fs, kb_service)
    chapter_service = ChapterService(db, course_fs, kb_service, course_service)
    question_service = QuestionService(
        db, cfg.questions_dir, course_fs, kb_service, course_service, chapter_service
    )
    cli_terminal_service = CLITerminalService(
        db, course_fs, kb_service, course_service, chapter_service, question_service
    )
    idea_service = IdeaService(db, course_fs, course_service)
    library_service = LibraryService(cfg.library_dir)
    chat_service = ChatService(kb_service, course_service)
    event_bus = events_ws.EventBus()
    watcher_manager = WatcherManager(
        db=db,
        course_fs=course_fs,
        question_service=question_service,
        event_bus=event_bus,
        enabled=enable_watcher,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        watcher_manager.start()
        try:
            yield
        finally:
            await watcher_manager.stop()

    async def check_origin(conn: HTTPConnection) -> None:
        # Sandboxed HTML has an opaque Origin. CORS alone still allows simple POSTs.
        origin = conn.headers.get("origin")
        if conn.scope["type"] == "http" and conn.url.path.startswith("/api/"):
            if origin is not None and origin not in local_origins:
                raise HTTPException(status_code=403, detail="Origin not allowed")

    app = FastAPI(
        title="Organon", version=__version__, lifespan=lifespan,
        dependencies=[Depends(check_origin)],
    )
    app.state.config = cfg
    app.state.launch_db = launch_db
    app.state.pending_workspace = None
    local_origins = {
        f"http://{host}:{port}"
        for host in ("localhost", "127.0.0.1", "[::1]")
        for port in (5173, cfg.port)
    }
    app.state.ws_tickets = events_ws.SocketTickets(local_origins)
    app.state.db = db
    app.state.course_fs = course_fs
    app.state.kb = kb_service
    app.state.course_service = course_service
    app.state.chapter_service = chapter_service
    app.state.question_service = question_service
    app.state.cli_terminal_service = cli_terminal_service
    app.state.idea_service = idea_service
    app.state.library_service = library_service
    app.state.chat_service = chat_service
    app.state.event_bus = event_bus
    app.state.watcher_manager = watcher_manager

    # Apply persisted GeneralSettings custom paths on startup
    default_gen = settings_router.default_general_from_config(cfg)
    persisted = settings_router.load_settings(db, default_general=default_gen, with_secrets=False)
    settings_router.apply_general_paths_to_app(app, persisted.general)
    chapter_service.recover_interrupted_generations()

    @app.exception_handler(PracticeConflict)
    @app.exception_handler(ChapterBusyError)
    async def handle_conflict(_request: Request, exc: Exception) -> JSONResponse:
        return JSONResponse(status_code=409, content={"detail": str(exc)})

    @app.exception_handler(ResourceDirectoryMissingError)
    async def handle_missing_dir(
        _request: Request, exc: ResourceDirectoryMissingError
    ) -> JSONResponse:
        return JSONResponse(status_code=404, content={"detail": str(exc)})

    app.add_middleware(
        CORSMiddleware,
        allow_origins=sorted(local_origins),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(settings_router.router)
    app.include_router(fs_sync_router.router)
    app.include_router(kb_router.router)
    app.include_router(library_router.router)
    app.include_router(courses_router.router)
    app.include_router(chapters_router.router)
    app.include_router(questions_router.router)
    app.include_router(cli_tasks_router.router)
    app.include_router(ideas_router.router)
    app.include_router(chat_router.router)
    app.include_router(events_ws.router)
    app.include_router(terminal_ws.router)

    # Serve compiled frontend assets when built into backend/organon/static
    static_dir = cfg.static_dir.resolve()
    index_html = static_dir / "index.html"
    if index_html.is_file() and not index_html.is_symlink():
        assets_dir = static_dir / "assets"
        if assets_dir.is_dir() and not assets_dir.is_symlink():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        async def serve_spa(full_path: str) -> FileResponse:
            if full_path.startswith(("api/", "ws/")) or full_path in {"api", "ws"}:
                raise HTTPException(status_code=404, detail="API endpoint not found")
            try:
                candidate = (static_dir / full_path).resolve()
            except (OSError, RuntimeError, ValueError) as exc:
                raise HTTPException(404, "Invalid resource") from exc
            if not candidate.is_relative_to(static_dir):
                raise HTTPException(404, "Invalid resource")
            if full_path and candidate.is_file():
                return FileResponse(candidate)
            return FileResponse(index_html)

    return app


def run() -> None:
    cfg = AppConfig.from_env()
    uvicorn.run(
        "organon.main:create_app",
        factory=True,
        host=cfg.host,
        port=cfg.port,
        reload=False,
    )
