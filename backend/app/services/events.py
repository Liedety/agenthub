from __future__ import annotations

import asyncio
import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from fastapi import WebSocket


@dataclass
class UIConnection:
    websocket: WebSocket
    user_id: uuid.UUID


@dataclass
class RunnerConnection:
    websocket: WebSocket
    user_id: uuid.UUID
    agent_id: uuid.UUID
    agent_slug: str


class EventHub:
    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._ui_by_user: dict[uuid.UUID, set[WebSocket]] = defaultdict(set)
        self._runner_by_agent: dict[uuid.UUID, RunnerConnection] = {}
        self._project_subs: dict[uuid.UUID, set[uuid.UUID]] = defaultdict(set)  # project_id -> user_ids
        self._project_waiters: dict[uuid.UUID, set[asyncio.Event]] = defaultdict(set)

    async def register_ui(
        self, user_id: uuid.UUID, project_ids: list[uuid.UUID], ws: WebSocket
    ) -> None:
        async with self._lock:
            self._ui_by_user[user_id].add(ws)
            for pid in project_ids:
                self._project_subs[pid].add(user_id)

    async def unregister_ui(self, user_id: uuid.UUID, ws: WebSocket) -> None:
        async with self._lock:
            conns = self._ui_by_user.get(user_id)
            if conns:
                conns.discard(ws)
                if not conns:
                    self._ui_by_user.pop(user_id, None)
                    for pid in list(self._project_subs.keys()):
                        self._project_subs[pid].discard(user_id)
                        if not self._project_subs[pid]:
                            self._project_subs.pop(pid, None)

    async def subscribe_user_to_project(self, user_id: uuid.UUID, project_id: uuid.UUID) -> None:
        async with self._lock:
            if user_id in self._ui_by_user:
                self._project_subs[project_id].add(user_id)

    async def revoke_user_from_project(self, user_id: uuid.UUID, project_id: uuid.UUID) -> None:
        async with self._lock:
            if project_id in self._project_subs:
                self._project_subs[project_id].discard(user_id)

    async def register_runner(
        self,
        agent_id: uuid.UUID,
        agent_slug: str,
        user_id: uuid.UUID,
        ws: WebSocket,
    ) -> None:
        async with self._lock:
            self._runner_by_agent[agent_id] = RunnerConnection(
                websocket=ws,
                user_id=user_id,
                agent_id=agent_id,
                agent_slug=agent_slug,
            )

    async def unregister_runner(self, agent_id: uuid.UUID, ws: WebSocket) -> bool:
        async with self._lock:
            cur = self._runner_by_agent.get(agent_id)
            if cur is not None and cur.websocket is ws:
                self._runner_by_agent.pop(agent_id, None)
                return True
            return False

    def is_runner_connected(self, agent_id: uuid.UUID) -> bool:
        return agent_id in self._runner_by_agent

    async def notify_project_waiters(self, project_id: uuid.UUID) -> None:
        async with self._lock:
            waiters = list(self._project_waiters.get(project_id, set()))
        for ev in waiters:
            ev.set()

    async def wait_project_event(self, project_id: uuid.UUID, timeout: float) -> bool:
        ev = asyncio.Event()
        async with self._lock:
            self._project_waiters[project_id].add(ev)
        try:
            await asyncio.wait_for(ev.wait(), timeout=max(0.1, timeout))
            return True
        except TimeoutError:
            return False
        finally:
            async with self._lock:
                waiters = self._project_waiters.get(project_id)
                if waiters is not None:
                    waiters.discard(ev)
                    if not waiters:
                        self._project_waiters.pop(project_id, None)

    async def broadcast_project(
        self,
        project_id: uuid.UUID,
        event_type: str,
        payload: dict[str, Any],
        allowed_user_ids: set[uuid.UUID] | None = None,
    ) -> None:
        message = {
            "type": event_type,
            "project_id": str(project_id),
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "payload": payload,
        }
        async with self._lock:
            user_ids = set(self._project_subs.get(project_id, set()))
            if allowed_user_ids is not None:
                user_ids &= allowed_user_ids
            targets: list[tuple[uuid.UUID, WebSocket]] = []
            for uid in user_ids:
                for ws in self._ui_by_user.get(uid, set()):
                    targets.append((uid, ws))

        stale: list[tuple[uuid.UUID, WebSocket]] = []
        for uid, ws in targets:
            try:
                await ws.send_json(message)
            except Exception:
                stale.append((uid, ws))
        for uid, ws in stale:
            await self.unregister_ui(uid, ws)
        if event_type.startswith(("task.", "message.")):
            await self.notify_project_waiters(project_id)

    async def send_to_user(
        self, user_id: uuid.UUID, event_type: str, payload: dict[str, Any]
    ) -> None:
        message = {
            "type": event_type,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "payload": payload,
        }
        async with self._lock:
            sockets = list(self._ui_by_user.get(user_id, set()))
        stale: list[WebSocket] = []
        for ws in sockets:
            try:
                await ws.send_json(message)
            except Exception:
                stale.append(ws)
        for ws in stale:
            await self.unregister_ui(user_id, ws)

    async def send_to_runner(
        self, agent_id: uuid.UUID, event_type: str, payload: dict[str, Any]
    ) -> bool:
        async with self._lock:
            conn = self._runner_by_agent.get(agent_id)
        if conn is None:
            return False
        message = {
            "type": event_type,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "payload": payload,
        }
        try:
            await conn.websocket.send_json(message)
            return True
        except Exception:
            await self.unregister_runner(agent_id, conn.websocket)
            return False


event_hub = EventHub()
