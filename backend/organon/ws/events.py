"""WebSocket event broadcast bus + HTTP UI control bridge for terminal CLI integration."""

from __future__ import annotations

import asyncio
import secrets
import time
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field

router = APIRouter(tags=["events"])


class SocketTickets:
    """Short-lived, origin- and channel-bound tickets for this local app instance."""

    def __init__(self, origins: set[str]) -> None:
        self.origins = origins
        self.pending: dict[str, tuple[str, str, float]] = {}

    def issue(self, origin: str, channel: str) -> str:
        if origin not in self.origins:
            raise HTTPException(403, "不允许的 WebSocket 来源")
        now = time.monotonic()
        self.pending = {k: v for k, v in self.pending.items() if v[2] > now}
        if len(self.pending) >= 256:
            raise HTTPException(429, "请稍后重试")
        ticket = secrets.token_urlsafe(32)
        self.pending[ticket] = (origin, channel, now + 30)
        return ticket

    async def accept(self, ws: WebSocket, channel: str) -> bool:
        origins = ws.headers.getlist("origin")
        protocols = ws.scope.get("subprotocols", [])
        if len(origins) == 1 and origins[0] in self.origins and len(protocols) == 2:
            protocol, ticket = protocols
            entry = self.pending.pop(ticket, None)
            if (
                protocol == "organon"
                and entry
                and entry[:2] == (origins[0], channel)
                and entry[2] > time.monotonic()
            ):
                await ws.accept(subprotocol="organon")
                return True
        await ws.close(code=1008)
        return False


@router.post("/api/ws-ticket/{channel}")
async def issue_ticket(channel: Literal["events", "terminal"], request: Request):
    from fastapi.responses import JSONResponse

    origins = request.headers.getlist("origin")
    if len(origins) != 1 or request.headers.get("sec-fetch-site", "same-origin") != "same-origin":
        raise HTTPException(403, "需要本地同源请求")
    token = request.app.state.ws_tickets.issue(origins[0], channel)
    return JSONResponse({"ticket": token}, headers={"Cache-Control": "no-store"})


class EventBus:
    def __init__(self) -> None:
        self._clients: set[WebSocket] = set()
        self._lock = asyncio.Lock()

    async def connect(self, ws: WebSocket) -> None:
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
    if not await websocket.app.state.ws_tickets.accept(websocket, "events"):
        return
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
