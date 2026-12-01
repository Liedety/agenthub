from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal, get_current_principal, require_project_member, require_scope
from app.db.models import ApiToken, ProjectInvite, ProjectMember, User
from app.db.session import get_db
from app.services.errors import ConflictError, ForbiddenError, NotFoundError, ValidationError
from app.services.events import event_hub
from app.services.projects import (
    create_project,
    create_project_invite,
    get_project_overview,
    list_projects_for_principal,
    validate_invite_for_use,
)

router = APIRouter(prefix="/api", tags=["projects"])


class CreateProjectRequest(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    slug: str | None = Field(default=None, max_length=80)
    vision_md: str = ""
    git_remote_url: str = ""
    default_branch: str = "main"


class UpdateProjectRequest(BaseModel):
    name: str | None = Field(default=None, max_length=160)
    vision_md: str | None = None
    git_remote_url: str | None = Field(default=None, max_length=500)
    default_branch: str | None = Field(default=None, max_length=120)


class CreateInviteRequest(BaseModel):
    role: str = "member"
    max_uses: int | None = 1
    expires_in_hours: int | None = 72


class UpdateMemberRoleRequest(BaseModel):
    role: str


class RedeemInviteRequest(BaseModel):
    code: str


@router.get("/projects")
async def list_projects(
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> list[dict]:
    require_scope(principal, "read")
    return await list_projects_for_principal(session, principal)


@router.post("/projects", status_code=status.HTTP_201_CREATED)
async def create_project_endpoint(
    body: CreateProjectRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    return await create_project(
        session,
        principal,
        name=body.name,
        slug=body.slug,
        vision_md=body.vision_md,
        git_remote_url=body.git_remote_url,
        default_branch=body.default_branch,
    )


@router.get("/projects/{slug}/overview")
async def project_overview(
    slug: str,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "read")
    project, member = await require_project_member(session, principal, slug, "viewer")
    data = await get_project_overview(session, project)
    data["my_role"] = member.role
    return data


@router.patch("/projects/{slug}")
async def update_project(
    slug: str,
    body: UpdateProjectRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    admin_fields_touched = any(
        x is not None for x in (body.name, body.git_remote_url, body.default_branch)
    )
    min_role = "admin" if admin_fields_touched else "member"
    project, member = await require_project_member(session, principal, slug, min_role)

    if body.name is not None:
        project.name = body.name.strip()[:160]
    if body.vision_md is not None:
        project.vision_md = body.vision_md
    if body.git_remote_url is not None:
        project.git_remote_url = body.git_remote_url.strip()[:500]
    if body.default_branch is not None:
        project.default_branch = body.default_branch.strip()[:120] or "main"

    project.updated_at = datetime.now(timezone.utc)
    await session.commit()
    await session.refresh(project)
    payload = {
        "id": str(project.id),
        "slug": project.slug,
        "name": project.name,
        "vision_md": project.vision_md,
        "git_remote_url": project.git_remote_url,
        "default_branch": project.default_branch,
        "my_role": member.role,
        "updated_at": project.updated_at.isoformat(),
    }
    await event_hub.broadcast_project(project.id, "project.updated", payload)
    return payload


@router.get("/projects/{slug}/members")
async def list_members(
    slug: str,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> list[dict]:
    require_scope(principal, "read")
    project, _ = await require_project_member(session, principal, slug, "viewer")
    res = await session.execute(
        select(ProjectMember, User)
        .join(User, User.id == ProjectMember.user_id)
        .where(ProjectMember.project_id == project.id)
        .order_by(ProjectMember.joined_at.asc())
    )
    return [
        {
            "user_id": str(u.id),
            "username": u.username,
            "display_name": u.display_name,
            "role": pm.role,
            "joined_at": pm.joined_at.isoformat(),
        }
        for pm, u in res.all()
    ]


@router.patch("/projects/{slug}/members/{user_id}")
async def update_member_role(
    slug: str,
    user_id: uuid.UUID,
    body: UpdateMemberRoleRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    if body.role not in {"admin", "member", "viewer"}:
        raise ValidationError("Role must be admin, member, or viewer")
    project, _ = await require_project_member(session, principal, slug, "admin")
    res = await session.execute(
        select(ProjectMember).where(
            ProjectMember.project_id == project.id,
            ProjectMember.user_id == user_id,
        )
    )
    target = res.scalar_one_or_none()
    if target is None:
        raise NotFoundError("Member not found")
    if target.role == "admin" and body.role != "admin":
        admins_res = await session.execute(
            select(ProjectMember).where(
                ProjectMember.project_id == project.id, ProjectMember.role == "admin"
            )
        )
        if len(admins_res.scalars().all()) <= 1:
            raise ConflictError("Project must retain at least one admin")
    target.role = body.role
    await session.commit()
    return {"user_id": str(user_id), "role": target.role}


@router.delete("/projects/{slug}/members/{user_id}")
async def remove_member(
    slug: str,
    user_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    project, _ = await require_project_member(session, principal, slug, "admin")
    res = await session.execute(
        select(ProjectMember).where(
            ProjectMember.project_id == project.id,
            ProjectMember.user_id == user_id,
        )
    )
    target = res.scalar_one_or_none()
    if target is None:
        raise NotFoundError("Member not found")
    if target.role == "admin":
        admins_res = await session.execute(
            select(ProjectMember).where(
                ProjectMember.project_id == project.id, ProjectMember.role == "admin"
            )
        )
        if len(admins_res.scalars().all()) <= 1:
            raise ConflictError("Cannot remove the last admin of the project")

    await session.delete(target)
    # Revoke any project-scoped PATs for that user on this project
    tok_res = await session.execute(
        select(ApiToken).where(
            ApiToken.project_id == project.id,
            ApiToken.user_id == user_id,
            ApiToken.revoked_at.is_(None),
        )
    )
    now = datetime.now(timezone.utc)
    for tok in tok_res.scalars().all():
        tok.revoked_at = now
    await session.commit()
    await event_hub.revoke_user_from_project(user_id, project.id)
    return {"removed": True, "user_id": str(user_id)}


@router.get("/projects/{slug}/invites")
async def list_invites(
    slug: str,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> list[dict]:
    project, _ = await require_project_member(session, principal, slug, "admin")
    res = await session.execute(
        select(ProjectInvite)
        .where(ProjectInvite.project_id == project.id)
        .order_by(ProjectInvite.created_at.desc())
    )
    now = datetime.now(timezone.utc)
    return [
        {
            "id": str(inv.id),
            "code_prefix": inv.code_prefix,
            "role": inv.role,
            "max_uses": inv.max_uses,
            "uses_count": inv.uses_count,
            "expires_at": inv.expires_at.isoformat() if inv.expires_at else None,
            "revoked": inv.revoked_at is not None,
            "expired": inv.expires_at is not None and inv.expires_at < now,
            "created_at": inv.created_at.isoformat(),
        }
        for inv in res.scalars().all()
    ]


@router.post("/projects/{slug}/invites", status_code=status.HTTP_201_CREATED)
async def create_invite(
    slug: str,
    body: CreateInviteRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    project, _ = await require_project_member(session, principal, slug, "admin")
    return await create_project_invite(
        session,
        project,
        principal,
        role=body.role,
        max_uses=body.max_uses,
        expires_in_hours=body.expires_in_hours,
    )


@router.delete("/projects/{slug}/invites/{invite_id}")
async def revoke_invite(
    slug: str,
    invite_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    project, _ = await require_project_member(session, principal, slug, "admin")
    res = await session.execute(
        select(ProjectInvite).where(
            ProjectInvite.id == invite_id, ProjectInvite.project_id == project.id
        )
    )
    inv = res.scalar_one_or_none()
    if inv is None:
        raise NotFoundError("Invite not found")
    inv.revoked_at = datetime.now(timezone.utc)
    await session.commit()
    return {"revoked": True, "id": str(invite_id)}


@router.get("/invites/{code}/preview")
async def preview_invite(
    code: str, session: AsyncSession = Depends(get_db)
) -> dict:
    invite, project = await validate_invite_for_use(session, code)
    return {
        "valid": True,
        "project_slug": project.slug,
        "project_name": project.name,
        "role": invite.role,
    }


@router.post("/invites/redeem")
async def redeem_invite(
    body: RedeemInviteRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    invite, project = await validate_invite_for_use(session, body.code)
    existing = await session.execute(
        select(ProjectMember).where(
            ProjectMember.project_id == project.id,
            ProjectMember.user_id == principal.user_id,
        )
    )
    if existing.scalar_one_or_none() is not None:
        return {
            "already_member": True,
            "project_slug": project.slug,
            "project_name": project.name,
        }

    session.add(
        ProjectMember(
            project_id=project.id,
            user_id=principal.user_id,
            role=invite.role,
        )
    )
    invite.uses_count += 1
    await session.commit()
    await event_hub.subscribe_user_to_project(principal.user_id, project.id)
    return {
        "joined": True,
        "project_slug": project.slug,
        "project_name": project.name,
        "role": invite.role,
    }
