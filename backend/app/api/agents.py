from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import ALL_SCOPES, Principal, get_current_principal, require_project_member
from app.auth.security import generate_pat_token
from app.db.models import Agent, ApiToken, Project, ProjectMember, User
from app.db.session import get_db
from app.services.errors import ConflictError, ForbiddenError, NotFoundError, ValidationError

router = APIRouter(prefix="/api", tags=["agents"])

VALID_AGENT_ROLES = frozenset({"orchestrator", "worker", "reviewer"})
VALID_RUNNER_KINDS = frozenset(
    {"antigravity", "opencode", "claude_code", "codex", "gemini_cli", "cursor", "custom"}
)
_AGENT_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,118}$")


class CreateAgentRequest(BaseModel):
    slug: str = Field(min_length=2, max_length=120)
    display_name: str = Field(min_length=1, max_length=160)
    role: str = "worker"
    runner_kind: str = "opencode"
    capabilities: list[str] = Field(default_factory=list)
    project_slug: str | None = None
    issue_token: bool = True
    token_scopes: list[str] = Field(default_factory=lambda: ["read", "write", "orchestrate", "runner"])


class UpdateAgentRequest(BaseModel):
    display_name: str | None = Field(default=None, max_length=160)
    role: str | None = None
    runner_kind: str | None = None
    capabilities: list[str] | None = None
    status: str | None = None


class RotateTokenRequest(BaseModel):
    revoke_previous: bool = True


def _agent_dict(agent: Agent, owner_username: str = "", project_slug: str | None = None) -> dict:
    return {
        "id": str(agent.id),
        "slug": agent.slug,
        "display_name": agent.display_name,
        "role": agent.role,
        "runner_kind": agent.runner_kind,
        "capabilities": list(agent.capabilities or []),
        "status": agent.status,
        "runner_connected": agent.runner_connected,
        "project_id": str(agent.project_id) if agent.project_id else None,
        "project_slug": project_slug,
        "owner_user_id": str(agent.owner_user_id),
        "owner_username": owner_username,
        "last_seen_at": agent.last_seen_at.isoformat() if agent.last_seen_at else None,
        "created_at": agent.created_at.isoformat(),
    }


@router.get("/agents")
async def list_my_agents(
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> list[dict]:
    res = await session.execute(
        select(Agent, User.username, Project.slug)
        .join(User, User.id == Agent.owner_user_id)
        .outerjoin(Project, Project.id == Agent.project_id)
        .where(Agent.owner_user_id == principal.user_id)
        .order_by(Agent.created_at.desc())
    )
    return [_agent_dict(a, uname, pslug) for a, uname, pslug in res.all()]


@router.get("/projects/{slug}/agents")
async def list_project_agents(
    slug: str,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> list[dict]:
    project, _ = await require_project_member(session, principal, slug, "viewer")
    res = await session.execute(
        select(Agent, User.username)
        .join(User, User.id == Agent.owner_user_id)
        .join(ProjectMember, ProjectMember.user_id == Agent.owner_user_id)
        .where(
            ProjectMember.project_id == project.id,
            (Agent.project_id.is_(None)) | (Agent.project_id == project.id),
        )
        .order_by(Agent.role, Agent.slug)
    )
    return [_agent_dict(a, uname, slug if a.project_id else None) for a, uname in res.all()]


@router.post("/agents", status_code=status.HTTP_201_CREATED)
async def create_agent(
    body: CreateAgentRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    clean_slug = body.slug.strip().lower()
    if not _AGENT_SLUG_RE.match(clean_slug):
        raise ValidationError("Agent slug must match ^[a-z0-9][a-z0-9_-]{1,118}$")
    if body.role not in VALID_AGENT_ROLES:
        raise ValidationError(f"Invalid role '{body.role}'")
    if body.runner_kind not in VALID_RUNNER_KINDS:
        raise ValidationError(f"Invalid runner_kind '{body.runner_kind}'")

    existing = await session.execute(select(Agent.id).where(Agent.slug == clean_slug))
    if existing.scalar_one_or_none() is not None:
        raise ConflictError(f"Agent slug '{clean_slug}' already exists")

    project_id: uuid.UUID | None = None
    if body.project_slug:
        project, _ = await require_project_member(session, principal, body.project_slug, "member")
        project_id = project.id

    agent = Agent(
        id=uuid.uuid4(),
        project_id=project_id,
        owner_user_id=principal.user_id,
        slug=clean_slug,
        display_name=body.display_name.strip()[:160],
        role=body.role,
        runner_kind=body.runner_kind,
        capabilities=sorted({c.strip().lower() for c in body.capabilities if c.strip()}),
        status="offline",
        runner_connected=False,
    )
    session.add(agent)
    await session.flush()

    raw_token: str | None = None
    if body.issue_token:
        valid_scopes = [s for s in body.token_scopes if s in ALL_SCOPES] or [
            "read",
            "write",
            "orchestrate",
            "runner",
        ]
        raw_token, prefix, token_hash = generate_pat_token()
        session.add(
            ApiToken(
                id=uuid.uuid4(),
                user_id=principal.user_id,
                agent_id=agent.id,
                project_id=project_id,
                name=f"{clean_slug}-default",
                token_prefix=prefix,
                token_hash=token_hash,
                scopes=valid_scopes,
            )
        )

    await session.commit()
    await session.refresh(agent)
    out = _agent_dict(agent, principal.username, body.project_slug)
    if raw_token is not None:
        out["issued_token"] = raw_token
    return out


@router.patch("/agents/{agent_id}")
async def update_agent(
    agent_id: uuid.UUID,
    body: UpdateAgentRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    res = await session.execute(select(Agent).where(Agent.id == agent_id))
    agent = res.scalar_one_or_none()
    if agent is None:
        raise NotFoundError("Agent not found")
    if agent.owner_user_id != principal.user_id and not principal.is_admin:
        raise ForbiddenError("Only the agent owner can update this agent")

    if body.display_name is not None:
        agent.display_name = body.display_name.strip()[:160]
    if body.role is not None:
        if body.role not in VALID_AGENT_ROLES:
            raise ValidationError("Invalid role")
        agent.role = body.role
    if body.runner_kind is not None:
        if body.runner_kind not in VALID_RUNNER_KINDS:
            raise ValidationError("Invalid runner_kind")
        agent.runner_kind = body.runner_kind
    if body.capabilities is not None:
        agent.capabilities = sorted({c.strip().lower() for c in body.capabilities if c.strip()})
    if body.status is not None and body.status in {"online", "busy", "offline"}:
        agent.status = body.status

    await session.commit()
    await session.refresh(agent)
    return _agent_dict(agent, principal.username)


@router.delete("/agents/{agent_id}")
async def delete_agent(
    agent_id: uuid.UUID,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    res = await session.execute(select(Agent).where(Agent.id == agent_id))
    agent = res.scalar_one_or_none()
    if agent is None:
        raise NotFoundError("Agent not found")
    if agent.owner_user_id != principal.user_id and not principal.is_admin:
        raise ForbiddenError("Only the agent owner can delete this agent")
    await session.delete(agent)
    await session.commit()
    return {"deleted": True, "id": str(agent_id)}


@router.post("/agents/{agent_id}/rotate-token", status_code=status.HTTP_201_CREATED)
async def rotate_agent_token(
    agent_id: uuid.UUID,
    body: RotateTokenRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    res = await session.execute(select(Agent).where(Agent.id == agent_id))
    agent = res.scalar_one_or_none()
    if agent is None:
        raise NotFoundError("Agent not found")
    if agent.owner_user_id != principal.user_id and not principal.is_admin:
        raise ForbiddenError("Only the agent owner can rotate tokens for this agent")

    now = datetime.now(timezone.utc)
    revoked_count = 0
    if body.revoke_previous:
        tok_res = await session.execute(
            select(ApiToken).where(
                ApiToken.agent_id == agent.id,
                ApiToken.revoked_at.is_(None),
            )
        )
        for existing_tok in tok_res.scalars().all():
            existing_tok.revoked_at = now
            revoked_count += 1

    scopes = ["read", "write", "orchestrate", "runner"]
    raw_token, prefix, token_hash = generate_pat_token()
    tok = ApiToken(
        id=uuid.uuid4(),
        user_id=principal.user_id,
        agent_id=agent.id,
        project_id=agent.project_id,
        name=f"{agent.slug}-mcp",
        token_prefix=prefix,
        token_hash=token_hash,
        scopes=scopes,
    )
    session.add(tok)
    await session.commit()
    await session.refresh(tok)
    return {
        "id": str(tok.id),
        "agent_id": str(agent.id),
        "agent_slug": agent.slug,
        "token": raw_token,
        "token_prefix": prefix,
        "scopes": list(tok.scopes),
        "revoked_count": revoked_count,
    }


@router.get("/agents/{agent_id}/mcp-config")
async def get_agent_mcp_configs(
    agent_id: uuid.UUID,
    hub_url: str = Query(default="http://127.0.0.1:8000"),
    token: str = Query(default="<YOUR_AGENTHUB_PAT_TOKEN>"),
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    res = await session.execute(select(Agent).where(Agent.id == agent_id))
    agent = res.scalar_one_or_none()
    if agent is None:
        raise NotFoundError("Agent not found")
    if agent.owner_user_id != principal.user_id and not principal.is_admin:
        raise ForbiddenError("Only the agent owner can generate MCP configs")

    base = hub_url.strip().rstrip("/")
    mcp_url = f"{base}/mcp"
    tok = token.strip() or "<YOUR_AGENTHUB_PAT_TOKEN>"

    opencode_cfg = json.dumps(
        {
            "$schema": "https://opencode.ai/config.json",
            "mcp": {
                "agenthub": {
                    "type": "remote",
                    "url": mcp_url,
                    "headers": {"Authorization": f"Bearer {tok}"},
                }
            },
        },
        indent=2,
    )

    claude_cmd = (
        f'claude mcp add --transport http agenthub "{mcp_url}" '
        f'--header "Authorization: Bearer {tok}"'
    )
    claude_json = json.dumps(
        {
            "mcpServers": {
                "agenthub": {
                    "type": "http",
                    "url": mcp_url,
                    "headers": {"Authorization": f"Bearer {tok}"},
                }
            }
        },
        indent=2,
    )

    cursor_json = json.dumps(
        {
            "mcpServers": {
                "agenthub": {
                    "url": mcp_url,
                    "headers": {"Authorization": f"Bearer {tok}"},
                }
            }
        },
        indent=2,
    )

    gemini_json = json.dumps(
        {
            "mcpServers": {
                "agenthub": {
                    "httpUrl": mcp_url,
                    "headers": {"Authorization": f"Bearer {tok}"},
                }
            }
        },
        indent=2,
    )

    codex_toml = (
        '[mcp_servers.agenthub]\n'
        f'url = "{mcp_url}"\n'
        'bearer_token_env_var = "AGENTHUB_TOKEN"\n\n'
        f'# PowerShell (Windows): $env:AGENTHUB_TOKEN="{tok}"\n'
        f'# Bash/Zsh (Linux):     export AGENTHUB_TOKEN="{tok}"\n'
    )

    antigravity_json = json.dumps(
        {
            "mcpServers": {
                "agenthub": {
                    "url": mcp_url,
                    "headers": {"Authorization": f"Bearer {tok}"},
                }
            }
        },
        indent=2,
    )

    return {
        "agent_slug": agent.slug,
        "mcp_url": mcp_url,
        "configs": {
            "antigravity": {
                "file": "~/.gemini/config/mcp_config.json",
                "format": "json",
                "content": antigravity_json,
            },
            "opencode": {
                "file": "opencode.json",
                "format": "json",
                "content": opencode_cfg,
            },
            "claude_code": {
                "file": ".mcp.json (or CLI)",
                "format": "text",
                "content": f"# CLI command:\n{claude_cmd}\n\n# Or .mcp.json:\n{claude_json}",
            },
            "cursor": {
                "file": ".cursor/mcp.json",
                "format": "json",
                "content": cursor_json,
            },
            "gemini_cli": {
                "file": "~/.gemini/settings.json",
                "format": "json",
                "content": gemini_json,
            },
            "codex": {
                "file": "~/.codex/config.toml",
                "format": "toml",
                "content": codex_toml,
            },
        },
    }
