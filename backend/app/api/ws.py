from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Query, WebSocket, WebSocketDisconnect
from sqlalchemy import select

from app.auth.deps import authenticate_jwt, authenticate_pat
from app.db.models import Agent, ProjectMember
from app.db.session import get_session_factory
from app.services.events import event_hub

router = APIRouter(tags=["ws"])


@router.websocket("/ws/ui")
async def ws_ui(ws: WebSocket, token: str = Query(...)) -> None:
    factory = get_session_factory()
    async with factory() as session:
        principal = await authenticate_jwt(session, token)
        if principal is None:
            await ws.close(code=4401)
            return
        pres = await session.execute(
            select(ProjectMember.project_id).where(ProjectMember.user_id == principal.user_id)
        )
        project_ids = [r[0] for r in pres.all()]

    await ws.accept()
    await event_hub.register_ui(principal.user_id, project_ids, ws)
    try:
        while True:
            data = await ws.receive_json()
            if isinstance(data, dict) and data.get("type") == "ping":
                await ws.send_json({"type": "pong"})
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        await event_hub.unregister_ui(principal.user_id, ws)


async def _set_runner_state(
    agent_id: uuid.UUID, connected: bool, status: str
) -> tuple[str, list[uuid.UUID]]:
    factory = get_session_factory()
    async with factory() as session:
        res = await session.execute(select(Agent).where(Agent.id == agent_id))
        agent = res.scalar_one_or_none()
        if agent is None:
            return "", []
        agent.runner_connected = connected
        agent.status = status
        agent.last_seen_at = datetime.now(timezone.utc)
        pres = await session.execute(
            select(ProjectMember.project_id).where(
                ProjectMember.user_id == agent.owner_user_id
            )
        )
        project_ids = [r[0] for r in pres.all()]
        slug = agent.slug
        await session.commit()
        return slug, project_ids


@router.websocket("/ws/runner")
async def ws_runner(ws: WebSocket, token: str = Query(...)) -> None:
    factory = get_session_factory()
    async with factory() as session:
        principal = await authenticate_pat(session, token)
        if (
            principal is None
            or principal.agent_id is None
            or not (principal.has_scope("runner") or principal.has_scope("write"))
        ):
            await ws.close(code=4401)
            return

    agent_id = principal.agent_id
    await ws.accept()
    await event_hub.register_runner(agent_id, principal.agent_slug or "", principal.user_id, ws)
    slug, project_ids = await _set_runner_state(agent_id, True, "online")
    for pid in project_ids:
        await event_hub.broadcast_project(
            pid,
            "agent.status",
            {"agent_id": str(agent_id), "agent_slug": slug, "runner_connected": True, "status": "online"},
        )

    try:
        while True:
            data = await ws.receive_json()
            if not isinstance(data, dict):
                continue
            msg_type = data.get("type", "")
            if msg_type == "ping":
                await ws.send_json({"type": "pong"})
            elif msg_type == "runner.log":
                await event_hub.send_to_user(
                    principal.user_id, "runner.log", data.get("payload", {})
                )
            elif msg_type == "runner.status":
                st = data.get("status", "online")
                if st in {"online", "busy", "offline"}:
                    _, pids = await _set_runner_state(agent_id, True, st)
                    for pid in pids:
                        await event_hub.broadcast_project(
                            pid,
                            "agent.status",
                            {"agent_id": str(agent_id), "agent_slug": slug, "runner_connected": True, "status": st},
                        )
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        was_current = await event_hub.unregister_runner(agent_id, ws)
        if was_current:
            slug, pids = await _set_runner_state(agent_id, False, "offline")
            for pid in pids:
                await event_hub.broadcast_project(
                    pid,
                    "agent.status",
                    {"agent_id": str(agent_id), "agent_slug": slug, "runner_connected": False, "status": "offline"},
                )
