from __future__ import annotations

import uuid
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timezone

from fastapi import Depends, Header, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.security import decode_jwt_token, sha256_hex
from app.db.models import Agent, ApiToken, Project, ProjectMember, User
from app.db.session import get_db
from app.services.errors import ForbiddenError, NotFoundError
from app.services.events import event_hub

ROLE_LEVELS = {"viewer": 0, "member": 1, "admin": 2}
ALL_SCOPES = frozenset({"read", "write", "orchestrate", "runner"})


@dataclass(frozen=True)
class Principal:
    user_id: uuid.UUID
    username: str
    display_name: str
    is_admin: bool
    scopes: frozenset[str]
    auth_type: str  # "jwt" | "pat"
    agent_id: uuid.UUID | None = None
    agent_slug: str | None = None
    token_project_id: uuid.UUID | None = None

    def has_scope(self, scope: str) -> bool:
        if self.auth_type == "jwt":
            return True
        return scope in self.scopes


current_mcp_principal: ContextVar[Principal | None] = ContextVar(
    "current_mcp_principal", default=None
)


async def authenticate_pat(session: AsyncSession, raw_token: str) -> Principal | None:
    if not raw_token or not raw_token.startswith("ah_"):
        return None
    token_hash = sha256_hex(raw_token)
    res = await session.execute(
        select(ApiToken).where(
            ApiToken.token_hash == token_hash,
            ApiToken.revoked_at.is_(None),
        )
    )
    api_token = res.scalar_one_or_none()
    if api_token is None:
        return None

    user_res = await session.execute(select(User).where(User.id == api_token.user_id))
    user = user_res.scalar_one_or_none()
    if user is None:
        return None

    agent_slug: str | None = None
    became_online_agent: Agent | None = None
    project_ids_to_notify: list[uuid.UUID] = []
    if api_token.agent_id is not None:
        agent_res = await session.execute(select(Agent).where(Agent.id == api_token.agent_id))
        agent = agent_res.scalar_one_or_none()
        if agent is None:
            return None
        agent_slug = agent.slug
        agent.last_seen_at = datetime.now(timezone.utc)
        if agent.status == "offline":
            agent.status = "online"
            became_online_agent = agent
            pm_res = await session.execute(
                select(ProjectMember.project_id).where(ProjectMember.user_id == agent.owner_user_id)
            )
            project_ids_to_notify = [r[0] for r in pm_res.all()]

    api_token.last_used_at = datetime.now(timezone.utc)
    await session.commit()

    if became_online_agent is not None:
        for pid in project_ids_to_notify:
            await event_hub.broadcast_project(
                pid,
                "agent.status",
                {
                    "agent_id": str(became_online_agent.id),
                    "agent_slug": became_online_agent.slug,
                    "runner_connected": became_online_agent.runner_connected,
                    "status": "online",
                },
            )

    return Principal(
        user_id=user.id,
        username=user.username,
        display_name=user.display_name,
        is_admin=user.is_admin,
        scopes=frozenset(api_token.scopes or ["read"]),
        auth_type="pat",
        agent_id=api_token.agent_id,
        agent_slug=agent_slug,
        token_project_id=api_token.project_id,
    )


async def authenticate_jwt(session: AsyncSession, raw_token: str) -> Principal | None:
    payload = decode_jwt_token(raw_token)
    if not payload or "sub" not in payload:
        return None
    try:
        user_id = uuid.UUID(str(payload["sub"]))
    except ValueError:
        return None
    res = await session.execute(select(User).where(User.id == user_id))
    user = res.scalar_one_or_none()
    if user is None:
        return None
    return Principal(
        user_id=user.id,
        username=user.username,
        display_name=user.display_name,
        is_admin=user.is_admin,
        scopes=ALL_SCOPES,
        auth_type="jwt",
    )


async def resolve_bearer_principal(session: AsyncSession, authorization: str | None) -> Principal | None:
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    if token.startswith("ah_"):
        return await authenticate_pat(session, token)
    return await authenticate_jwt(session, token)


async def get_current_principal(
    authorization: str | None = Header(default=None),
    session: AsyncSession = Depends(get_db),
) -> Principal:
    principal = await resolve_bearer_principal(session, authorization)
    if principal is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return principal


def require_scope(principal: Principal, scope: str) -> None:
    if not principal.has_scope(scope):
        raise ForbiddenError(f"Token missing required scope: {scope}")


async def require_project_member(
    session: AsyncSession,
    principal: Principal,
    project_slug: str,
    min_role: str = "viewer",
) -> tuple[Project, ProjectMember]:
    proj_res = await session.execute(select(Project).where(Project.slug == project_slug))
    project = proj_res.scalar_one_or_none()
    if project is None:
        raise NotFoundError(f"Project '{project_slug}' not found")

    if principal.token_project_id is not None and principal.token_project_id != project.id:
        raise ForbiddenError("Token is scoped to a different project")

    mem_res = await session.execute(
        select(ProjectMember).where(
            ProjectMember.project_id == project.id,
            ProjectMember.user_id == principal.user_id,
        )
    )
    member = mem_res.scalar_one_or_none()
    if member is None:
        raise ForbiddenError("Not a member of this project")

    if ROLE_LEVELS.get(member.role, -1) < ROLE_LEVELS.get(min_role, 0):
        raise ForbiddenError(f"Role '{min_role}' or higher required")

    return project, member
