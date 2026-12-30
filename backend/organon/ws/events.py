"""WebSocket event broadcast bus + HTTP UI control bridge for terminal CLI integration."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

router = APIRouter(tags=["events"])


class EventBus:
    def __init__(self) -> None:
        self._clients: set[WebSocket] = set()
        self._lock = asyncio.Lock()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        async with self._lock:
            self._clients.add(ws)

    async def disconnect(self, ws: WebSocket) -> None:
        async with self._lock:
            self._clients.discard(ws)

    async def broadcast(self, event_type: str, payload: dict[str, Any]) -> int:
        message = {"type": event_type, "payload": payload}
        async with self._lock:
            clients = list(self._clients)
        stale: list[WebSocket] = []
        delivered = 0
        for ws in clients:
            try:
                await ws.send_json(message)
                delivered += 1
            except Exception:
                stale.append(ws)
        if stale:
            async with self._lock:
                for ws in stale:
                    self._clients.discard(ws)
        return delivered


class UICommandRequest(BaseModel):
    action: str = Field(min_length=1)
    payload: dict[str, Any] = Field(default_factory=dict)


@router.websocket("/ws/events")
async def ws_events(websocket: WebSocket) -> None:
    bus: EventBus = websocket.app.state.event_bus
    await bus.connect(websocket)
    try:
        while True:
            # Keep connection alive; ignore client pings/messages
            await websocket.receive_text()
    except WebSocketDisconnect:
        await bus.disconnect(websocket)
    except Exception:
        await bus.disconnect(websocket)


@router.post("/api/ui/command")
async def post_ui_command(cmd: UICommandRequest, request: Request) -> dict[str, object]:
    bus: EventBus = request.app.state.event_bus
    delivered = await bus.broadcast(
        "ui_command",
        {"action": cmd.action, "payload": cmd.payload},
    )
    return {"ok": True, "action": cmd.action, "delivered": delivered}
