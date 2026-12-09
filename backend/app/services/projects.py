from __future__ import annotations

import re
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal, require_project_member
from app.auth.security import generate_invite_code, normalize_invite_code, sha256_hex
from app.db.models import (
    Agent,
    Document,
    Message,
    Project,
    ProjectInvite,
    ProjectMember,
    Task,
    User,
)
from app.services.errors import ConflictError, ForbiddenError, NotFoundError, ValidationError
from app.services.events import event_hub

_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,78}$")


def _slugify(raw: str) -> str:
    s = re.sub(r"[^a-z0-9_-]+", "-", raw.lower().strip()).strip("-")
    if len(s) < 2:
        s = f"project-{uuid.uuid4().hex[:6]}"
    return s[:78]


async def list_projects_for_principal(
    session: AsyncSession, principal: Principal
) -> list[dict]:
    stmt = (
        select(Project, ProjectMember.role)
        .join(ProjectMember, ProjectMember.project_id == Project.id)
        .where(ProjectMember.user_id == principal.user_id)
        .order_by(Project.created_at.desc())
    )
    if principal.token_project_id is not None:
        stmt = stmt.where(Project.id == principal.token_project_id)

    rows = (await session.execute(stmt)).all()
    return [
        {
            "id": str(p.id),
            "slug": p.slug,
            "name": p.name,
            "vision_md": p.vision_md,
            "git_remote_url": p.git_remote_url,
            "default_branch": p.default_branch,
            "my_role": role,
            "created_at": p.created_at.isoformat(),
            "updated_at": p.updated_at.isoformat(),
        }
        for p, role in rows
    ]


async def create_project(
    session: AsyncSession,
    principal: Principal,
    *,
    name: str,
    slug: str | None = None,
    vision_md: str = "",
    git_remote_url: str = "",
    default_branch: str = "main",
) -> dict:
    clean_slug = slug.strip().lower() if slug else _slugify(name)
    if not _SLUG_RE.match(clean_slug):
        raise ValidationError("Slug must match ^[a-z0-9][a-z0-9_-]{1,78}$")

    existing = await session.execute(select(Project.id).where(Project.slug == clean_slug))
    if existing.scalar_one_or_none() is not None:
        raise ConflictError(f"Project slug '{clean_slug}' already exists")

    project = Project(
        id=uuid.uuid4(),
        slug=clean_slug,
        name=name.strip()[:160],
        vision_md=vision_md,
        git_remote_url=git_remote_url.strip()[:500],
        default_branch=default_branch.strip()[:120] or "main",
        created_by_user_id=principal.user_id,
    )
    session.add(project)
    await session.flush()

    session.add(
        ProjectMember(
            project_id=project.id,
            user_id=principal.user_id,
            role="admin",
        )
    )
    await session.commit()
    await session.refresh(project)
    await event_hub.subscribe_user_to_project(principal.user_id, project.id)
    out = {
        "id": str(project.id),
        "slug": project.slug,
        "name": project.name,
        "vision_md": project.vision_md,
        "git_remote_url": project.git_remote_url,
        "default_branch": project.default_branch,
        "my_role": "admin",
        "created_at": project.created_at.isoformat(),
        "updated_at": project.updated_at.isoformat(),
    }
    await event_hub.send_to_user(principal.user_id, "project.created", out)
    return out


async def update_project(
    session: AsyncSession,
    principal: Principal,
    project_slug: str,
    *,
    name: str | None = None,
    vision_md: str | None = None,
    git_remote_url: str | None = None,
    default_branch: str | None = None,
) -> dict:
    admin_fields_touched = any(
        x is not None for x in (name, git_remote_url, default_branch)
    )
    min_role = "admin" if admin_fields_touched else "member"
    project, member = await require_project_member(session, principal, project_slug, min_role)

    if name is not None:
        clean_name = name.strip()[:160]
        if not clean_name:
            raise ValidationError("Project name cannot be empty")
        project.name = clean_name
    if vision_md is not None:
        project.vision_md = vision_md
    if git_remote_url is not None:
        project.git_remote_url = git_remote_url.strip()[:500]
    if default_branch is not None:
        project.default_branch = default_branch.strip()[:120] or "main"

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
        "created_at": project.created_at.isoformat(),
        "updated_at": project.updated_at.isoformat(),
    }
    await event_hub.broadcast_project(project.id, "project.updated", payload)
    return payload


async def get_project_overview(session: AsyncSession, project: Project) -> dict:
    # Task counts by status
    tres = await session.execute(
        select(Task.status, func.count(Task.id))
        .where(Task.project_id == project.id)
        .group_by(Task.status)
    )
    task_counts = {status: int(cnt) for status, cnt in tres.all()}

    # Docs index
    dres = await session.execute(
        select(Document.id, Document.path, Document.title, Document.doc_type, Document.version)
        .where(Document.project_id == project.id)
        .order_by(Document.doc_type, Document.path)
    )
    docs = [
        {
            "id": str(did),
            "path": path,
            "title": title,
            "doc_type": doc_type,
            "version": ver,
        }
        for did, path, title, doc_type, ver in dres.all()
    ]

    # Agents belonging to project members
    ares = await session.execute(
        select(Agent, User.username)
        .join(User, User.id == Agent.owner_user_id)
        .join(ProjectMember, ProjectMember.user_id == Agent.owner_user_id)
        .where(
            ProjectMember.project_id == project.id,
            (Agent.project_id.is_(None)) | (Agent.project_id == project.id),
        )
        .order_by(Agent.role, Agent.slug)
    )
    agents = [
        {
            "id": str(a.id),
            "slug": a.slug,
            "display_name": a.display_name,
            "role": a.role,
            "runner_kind": a.runner_kind,
            "capabilities": list(a.capabilities or []),
            "status": a.status,
            "runner_connected": a.runner_connected,
            "owner_username": uname,
            "last_seen_at": a.last_seen_at.isoformat() if a.last_seen_at else None,
        }
        for a, uname in ares.all()
    ]

    return {
        "project": {
            "id": str(project.id),
            "slug": project.slug,
            "name": project.name,
            "vision_md": project.vision_md,
            "git_remote_url": project.git_remote_url,
            "default_branch": project.default_branch,
            "updated_at": project.updated_at.isoformat(),
        },
        "task_counts": task_counts,
        "documents": docs,
        "agents": agents,
    }


async def create_project_invite(
    session: AsyncSession,
    project: Project,
    principal: Principal,
    *,
    role: str = "member",
    max_uses: int | None = 1,
    expires_in_hours: int | None = 72,
) -> dict:
    if role not in {"admin", "member", "viewer"}:
        raise ValidationError("Invite role must be admin, member, or viewer")
    if max_uses is not None and max_uses < 1:
        raise ValidationError("max_uses must be >= 1 or null")

    raw_code, prefix, code_hash = generate_invite_code()
    expires_at = (
        datetime.now(timezone.utc) + timedelta(hours=expires_in_hours)
        if expires_in_hours and expires_in_hours > 0
        else None
    )
    invite = ProjectInvite(
        id=uuid.uuid4(),
        project_id=project.id,
        role=role,
        code_prefix=prefix,
        code_hash=code_hash,
        max_uses=max_uses,
        uses_count=0,
        expires_at=expires_at,
        created_by_user_id=principal.user_id,
    )
    session.add(invite)
    await session.commit()
    await session.refresh(invite)
    return {
        "id": str(invite.id),
        "project_slug": project.slug,
        "project_name": project.name,
        "code": raw_code,
        "code_prefix": invite.code_prefix,
        "role": invite.role,
        "max_uses": invite.max_uses,
        "uses_count": invite.uses_count,
        "expires_at": invite.expires_at.isoformat() if invite.expires_at else None,
        "created_at": invite.created_at.isoformat(),
    }


async def validate_invite_for_use(
    session: AsyncSession, raw_code: str
) -> tuple[ProjectInvite, Project]:
    norm = normalize_invite_code(raw_code)
    code_hash = sha256_hex(norm)
    res = await session.execute(
        select(ProjectInvite, Project)
        .join(Project, Project.id == ProjectInvite.project_id)
        .where(ProjectInvite.code_hash == code_hash)
    )
    pair = res.one_or_none()
    if pair is None:
        raise NotFoundError("Invite code not found")
    invite, project = pair
    if invite.revoked_at is not None:
        raise ForbiddenError("Invite code has been revoked")
    if invite.expires_at is not None and invite.expires_at < datetime.now(timezone.utc):
        raise ForbiddenError("Invite code has expired")
    if invite.max_uses is not None and invite.uses_count >= invite.max_uses:
        raise ForbiddenError("Invite code usage limit reached")
    return invite, project


async def post_project_message(
    session: AsyncSession,
    project: Project,
    principal: Principal,
    *,
    body_md: str,
    kind: str = "info",
    task_id: int | None = None,
    to_agent_slug: str | None = None,
) -> dict:
    if kind not in {"info", "question", "handoff", "review_request", "blocker"}:
        raise ValidationError(f"Unsupported message kind '{kind}'")

    to_agent_id: uuid.UUID | None = None
    if to_agent_slug:
        ares = await session.execute(select(Agent).where(Agent.slug == to_agent_slug.strip()))
        target = ares.scalar_one_or_none()
        if target is None:
            raise NotFoundError(f"Agent '{to_agent_slug}' not found")
        to_agent_id = target.id

    if task_id is not None:
        tres = await session.execute(
            select(Task.id).where(Task.project_id == project.id, Task.id == task_id)
        )
        if tres.scalar_one_or_none() is None:
            raise NotFoundError(f"Task #{task_id} not found in project")

    msg = Message(
        id=uuid.uuid4(),
        project_id=project.id,
        task_id=task_id,
        from_user_id=principal.user_id,
        from_agent_id=principal.agent_id,
        to_agent_id=to_agent_id,
        kind=kind,
        body_md=body_md.strip(),
    )
    session.add(msg)
    await session.commit()
    await session.refresh(msg)

    payload = {
        "id": str(msg.id),
        "project_id": str(project.id),
        "task_id": msg.task_id,
        "from_user": principal.username,
        "from_agent_slug": principal.agent_slug,
        "to_agent_slug": to_agent_slug,
        "kind": msg.kind,
        "body_md": msg.body_md,
        "read_at": None,
        "created_at": msg.created_at.isoformat(),
    }
    await event_hub.broadcast_project(project.id, "message.created", payload)
    return payload


async def list_project_messages(
    session: AsyncSession,
    project_id: uuid.UUID,
    *,
    for_agent_id: uuid.UUID | None = None,
    unread_only: bool = False,
    limit: int = 50,
) -> list[dict]:
    stmt = (
        select(Message)
        .where(Message.project_id == project_id)
        .order_by(Message.created_at.desc())
        .limit(max(1, min(limit, 200)))
    )
    if for_agent_id is not None:
        stmt = stmt.where((Message.to_agent_id == for_agent_id) | (Message.to_agent_id.is_(None)))
    if unread_only:
        stmt = stmt.where(Message.read_at.is_(None))

    rows = list(reversed(list((await session.execute(stmt)).scalars().all())))

    user_ids = {m.from_user_id for m in rows if m.from_user_id}
    agent_ids = {m.from_agent_id for m in rows if m.from_agent_id} | {
        m.to_agent_id for m in rows if m.to_agent_id
    }
    umap: dict[uuid.UUID, str] = {}
    if user_ids:
        ures = await session.execute(select(User.id, User.username).where(User.id.in_(list(user_ids))))
        umap = {uid: uname for uid, uname in ures.all()}
    amap: dict[uuid.UUID, str] = {}
    if agent_ids:
        ares = await session.execute(select(Agent.id, Agent.slug).where(Agent.id.in_(list(agent_ids))))
        amap = {aid: slug for aid, slug in ares.all()}

    return [
        {
            "id": str(m.id),
            "project_id": str(m.project_id),
            "task_id": m.task_id,
            "from_user": umap.get(m.from_user_id) if m.from_user_id else None,
            "from_agent_slug": amap.get(m.from_agent_id) if m.from_agent_id else None,
            "to_agent_slug": amap.get(m.to_agent_id) if m.to_agent_id else None,
            "kind": m.kind,
            "body_md": m.body_md,
            "read_at": m.read_at.isoformat() if m.read_at else None,
            "created_at": m.created_at.isoformat(),
        }
        for m in rows
    ]
