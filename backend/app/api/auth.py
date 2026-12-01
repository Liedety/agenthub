from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import ALL_SCOPES, Principal, get_current_principal
from app.auth.security import (
    create_jwt_token,
    generate_pat_token,
    hash_password,
    verify_password,
)
from app.db.models import Agent, ApiToken, Project, ProjectMember, User
from app.db.session import get_db
from app.services.errors import ConflictError, ForbiddenError, NotFoundError
from app.services.projects import validate_invite_for_use

router = APIRouter(prefix="/api", tags=["auth"])


class SetupRequest(BaseModel):
    username: str = Field(min_length=2, max_length=64, pattern=r"^[a-zA-Z0-9_.-]+$")
    display_name: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=6, max_length=200)


class LoginRequest(BaseModel):
    username: str
    password: str


class RegisterWithInviteRequest(BaseModel):
    invite_code: str = Field(min_length=4, max_length=64)
    username: str = Field(min_length=2, max_length=64, pattern=r"^[a-zA-Z0-9_.-]+$")
    display_name: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=6, max_length=200)


class CreateTokenRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    agent_id: uuid.UUID | None = None
    project_slug: str | None = None
    scopes: list[str] = Field(default_factory=lambda: ["read", "write", "orchestrate", "runner"])


def _user_dict(user: User) -> dict:
    return {
        "id": str(user.id),
        "username": user.username,
        "display_name": user.display_name,
        "is_admin": user.is_admin,
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


@router.get("/auth/setup-status")
async def setup_status(session: AsyncSession = Depends(get_db)) -> dict:
    count = (await session.execute(select(func.count(User.id)))).scalar_one()
    return {"needs_setup": count == 0}


@router.post("/auth/setup", status_code=status.HTTP_201_CREATED)
async def initial_setup(
    body: SetupRequest, session: AsyncSession = Depends(get_db)
) -> dict:
    count = (await session.execute(select(func.count(User.id)))).scalar_one()
    if count > 0:
        raise ForbiddenError("Initial setup has already been completed")

    user = User(
        id=uuid.uuid4(),
        username=body.username.strip().lower(),
        display_name=body.display_name.strip(),
        password_hash=hash_password(body.password),
        is_admin=True,
    )
    session.add(user)
    await session.commit()
    await session.refresh(user)
    token = create_jwt_token(user.id, user.username)
    return {"access_token": token, "token_type": "bearer", "user": _user_dict(user)}


@router.post("/auth/login")
async def login(body: LoginRequest, session: AsyncSession = Depends(get_db)) -> dict:
    uname = body.username.strip().lower()
    res = await session.execute(select(User).where(User.username == uname))
    user = res.scalar_one_or_none()
    if user is None or not verify_password(body.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password",
        )
    token = create_jwt_token(user.id, user.username)
    return {"access_token": token, "token_type": "bearer", "user": _user_dict(user)}


@router.post("/auth/register-with-invite", status_code=status.HTTP_201_CREATED)
async def register_with_invite(
    body: RegisterWithInviteRequest, session: AsyncSession = Depends(get_db)
) -> dict:
    invite, project = await validate_invite_for_use(session, body.invite_code)
    uname = body.username.strip().lower()
    existing = await session.execute(select(User.id).where(User.username == uname))
    if existing.scalar_one_or_none() is not None:
        raise ConflictError(f"Username '{uname}' is already taken")

    user = User(
        id=uuid.uuid4(),
        username=uname,
        display_name=body.display_name.strip(),
        password_hash=hash_password(body.password),
        is_admin=False,
    )
    session.add(user)
    await session.flush()

    session.add(
        ProjectMember(
            project_id=project.id,
            user_id=user.id,
            role=invite.role,
        )
    )
    invite.uses_count += 1
    await session.commit()
    await session.refresh(user)
    token = create_jwt_token(user.id, user.username)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": _user_dict(user),
        "joined_project": {
            "id": str(project.id),
            "slug": project.slug,
            "name": project.name,
            "role": invite.role,
        },
    }


@router.get("/auth/me")
async def auth_me(
    principal: Principal = Depends(get_current_principal),
) -> dict:
    return {
        "id": str(principal.user_id),
        "username": principal.username,
        "display_name": principal.display_name,
        "is_admin": principal.is_admin,
        "agent_id": str(principal.agent_id) if principal.agent_id else None,
        "agent_slug": principal.agent_slug,
        "scopes": sorted(principal.scopes),
    }


@router.get("/tokens")
async def list_tokens(
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> list[dict]:
    res = await session.execute(
        select(ApiToken, Agent.slug, Project.slug)
        .outerjoin(Agent, Agent.id == ApiToken.agent_id)
        .outerjoin(Project, Project.id == ApiToken.project_id)
        .where(ApiToken.user_id == principal.user_id, ApiToken.revoked_at.is_(None))
        .order_by(ApiToken.created_at.desc())
    )
    return [
        {
            "id": str(tok.id),
            "name": tok.name,
            "token_prefix": tok.token_prefix,
            "agent_id": str(tok.agent_id) if tok.agent_id else None,
            "agent_slug": agent_slug,
            "project_id": str(tok.project_id) if tok.project_id else None,
            "project_slug": proj_slug,
            "scopes": list(tok.scopes or []),
            "last_used_at": tok.last_used_at.isoformat() if tok.last_used_at else None,
            "created_at": tok.created_at.isoformat(),
        }
        for tok, agent_slug, proj_slug in res.all()
    ]


@router.post("/tokens", status_code=status.HTTP_201_CREATED)
async def create_token(
    body: CreateTokenRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    valid_scopes = [s for s in body.scopes if s in ALL_SCOPES] or ["read", "write"]

    if body.agent_id is not None:
        ares = await session.execute(select(Agent).where(Agent.id == body.agent_id))
        agent = ares.scalar_one_or_none()
        if agent is None:
            raise NotFoundError("Agent not found")
        if agent.owner_user_id != principal.user_id and not principal.is_admin:
            raise ForbiddenError("Cannot mint token for another user's agent")

    project_id: uuid.UUID | None = None
    if body.project_slug:
        pres = await session.execute(
            select(Project, ProjectMember)
            .join(ProjectMember, ProjectMember.project_id == Project.id)
            .where(Project.slug == body.project_slug, ProjectMember.user_id == principal.user_id)
        )
        pair = pres.one_or_none()
        if pair is None:
            raise ForbiddenError("Project not found or access denied")
        project_id = pair[0].id

    raw, prefix, token_hash = generate_pat_token()
    tok = ApiToken(
        id=uuid.uuid4(),
        user_id=principal.user_id,
        agent_id=body.agent_id,
        project_id=project_id,
        name=body.name.strip()[:120],
        token_prefix=prefix,
        token_hash=token_hash,
        scopes=valid_scopes,
    )
    session.add(tok)
    await session.commit()
    await session.refresh(tok)
    return {
        "id": str(tok.id),
        "name": tok.name,
        "token": raw,
        "token_prefix": tok.token_prefix,
        "scopes": list(tok.scopes),
        "project_slug": body.project_slug,
        "created_at": tok.created_at.isoformat(),
    }


@router.delete("/tokens/{token_id}")
async def revoke_token(
    token_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    res = await session.execute(select(ApiToken).where(ApiToken.id == token_id))
    tok = res.scalar_one_or_none()
    if tok is None:
        raise NotFoundError("Token not found")
    if tok.user_id != principal.user_id and not principal.is_admin:
        raise ForbiddenError("Cannot revoke another user's token")
    tok.revoked_at = datetime.now(timezone.utc)
    await session.commit()
    return {"revoked": True, "id": str(token_id)}
