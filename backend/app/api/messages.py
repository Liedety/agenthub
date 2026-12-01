from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal, get_current_principal, require_project_member, require_scope
from app.db.models import Message
from app.db.session import get_db
from app.services.projects import list_project_messages, post_project_message

router = APIRouter(prefix="/api", tags=["messages"])


class PostMessageRequest(BaseModel):
    body_md: str = Field(min_length=1, max_length=10000)
    kind: str = "info"
    task_id: int | None = None
    to_agent_slug: str | None = None


class AckMessagesRequest(BaseModel):
    message_ids: list[uuid.UUID]


@router.get("/projects/{slug}/messages")
async def get_messages(
    slug: str,
    unread_only: bool = Query(default=False),
    limit: int = Query(default=50, ge=1, le=200),
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> list[dict]:
    require_scope(principal, "read")
    project, _ = await require_project_member(session, principal, slug, "viewer")
    return await list_project_messages(
        session,
        project.id,
        for_agent_id=principal.agent_id,
        unread_only=unread_only,
        limit=limit,
    )


@router.post("/projects/{slug}/messages", status_code=status.HTTP_201_CREATED)
async def create_message(
    slug: str,
    body: PostMessageRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    project, _ = await require_project_member(session, principal, slug, "member")
    return await post_project_message(
        session,
        project,
        principal,
        body_md=body.body_md,
        kind=body.kind,
        task_id=body.task_id,
        to_agent_slug=body.to_agent_slug,
    )


@router.post("/projects/{slug}/messages/ack")
async def ack_messages(
    slug: str,
    body: AckMessagesRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    project, _ = await require_project_member(session, principal, slug, "member")
    if not body.message_ids:
        return {"acked": 0}
    res = await session.execute(
        select(Message).where(
            Message.project_id == project.id,
            Message.id.in_(body.message_ids),
            Message.read_at.is_(None),
        )
    )
    now = datetime.now(timezone.utc)
    count = 0
    for msg in res.scalars().all():
        msg.read_at = now
        count += 1
    await session.commit()
    return {"acked": count}
