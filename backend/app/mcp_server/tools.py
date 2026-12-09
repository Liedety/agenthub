from __future__ import annotations

import uuid

from sqlalchemy import select

from app.auth.deps import require_project_member, require_scope
from app.db.models import Agent, Message, ProjectMember, User
from app.db.session import get_session_factory
from app.mcp_server.server import get_mcp_principal, mcp
from app.services.errors import ForbiddenError
from app.services.events import event_hub
from app.services.knowledge import (
    get_document_by_path,
    list_documents as svc_list_documents,
    search_knowledge as svc_search_knowledge,
    upsert_document as svc_upsert_document,
)
from app.services.projects import (
    create_project as svc_create_project,
    get_project_overview as svc_get_project_overview,
    list_project_messages,
    list_projects_for_principal,
    post_project_message,
    update_project as svc_update_project,
)
from app.services.tasks import (
    claim_next_task as svc_claim_next_task,
    complete_task_run as svc_complete_task_run,
    create_task as svc_create_task,
    delete_task as svc_delete_task,
    dispatch_task as svc_dispatch_task,
    get_task_context as svc_get_task_context,
    list_tasks as svc_list_tasks,
    update_task as svc_update_task,
)


@mcp.tool(description="List projects accessible to the authenticated user or agent token.")
async def list_projects() -> list[dict]:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    async with get_session_factory()() as session:
        return await list_projects_for_principal(session, principal)


@mcp.tool(description="Create a new project in AgentHub (requires a global non-project-scoped agent token).")
async def create_project(
    name: str,
    slug: str | None = None,
    vision_md: str = "",
    git_remote_url: str = "",
    default_branch: str = "main",
) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "write")
    if principal.token_project_id is not None:
        raise ForbiddenError("Project-scoped token cannot create new projects; use a global agent token")
    async with get_session_factory()() as session:
        return await svc_create_project(
            session,
            principal,
            name=name,
            slug=slug,
            vision_md=vision_md,
            git_remote_url=git_remote_url,
            default_branch=default_branch,
        )


@mcp.tool(description="Update project vision (member+) or name/git_remote_url/default_branch (admin).")
async def update_project(
    project_slug: str,
    name: str | None = None,
    vision_md: str | None = None,
    git_remote_url: str | None = None,
    default_branch: str | None = None,
) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "write")
    async with get_session_factory()() as session:
        return await svc_update_project(
            session,
            principal,
            project_slug,
            name=name,
            vision_md=vision_md,
            git_remote_url=git_remote_url,
            default_branch=default_branch,
        )


@mcp.tool(
    description=(
        "Single-call fast startup brief: returns project vision & git repo, task counts, "
        "my_tasks assigned to this agent, active_tasks, document index, online agents, and unread inbox messages."
    )
)
async def get_agent_brief(
    project_slug: str,
    task_limit: int = 25,
    message_limit: int = 15,
) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    cap = max(1, min(task_limit, 100))
    msg_cap = max(1, min(message_limit, 100))
    async with get_session_factory()() as session:
        project, member = await require_project_member(session, principal, project_slug, "viewer")
        overview = await svc_get_project_overview(session, project)
        all_tasks = await svc_list_tasks(session, project.id)
        unread = await list_project_messages(
            session,
            project.id,
            for_agent_id=principal.agent_id,
            unread_only=True,
            limit=msg_cap,
        )

    compact_active = [
        {
            "id": t["id"],
            "title": t["title"],
            "status": t["status"],
            "priority": t["priority"],
            "is_unblocked": t["is_unblocked"],
            "assigned_agent_slug": t["assigned_agent_slug"],
            "git_branch": t["git_branch"],
            "depends_on": t["depends_on"],
        }
        for t in all_tasks
        if t["status"] not in {"done", "cancelled"}
    ][:cap]

    my_tasks = (
        [t for t in compact_active if t["assigned_agent_slug"] == principal.agent_slug]
        if principal.agent_slug
        else []
    )

    return {
        "project": {**overview["project"], "my_role": member.role},
        "task_counts": overview["task_counts"],
        "my_tasks": my_tasks,
        "active_tasks": compact_active,
        "documents": overview["documents"],
        "agents": overview["agents"],
        "unread_messages": unread,
    }


@mcp.tool(description="Get project overview: vision, git remote, document index, task counts, and agents.")
async def get_project_overview(project_slug: str) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    async with get_session_factory()() as session:
        project, member = await require_project_member(session, principal, project_slug, "viewer")
        data = await svc_get_project_overview(session, project)
        data["my_role"] = member.role
        return data


@mcp.tool(description="List agents belonging to members of the project, with roles, capabilities, and online status.")
async def list_agents(project_slug: str) -> list[dict]:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "viewer")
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
        return [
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
            }
            for a, uname in res.all()
        ]


@mcp.tool(description="List documents in the project knowledge base (ideas, specs, ADRs, notes).")
async def list_documents(
    project_slug: str,
    doc_type: str | None = None,
    prefix: str | None = None,
) -> list[dict]:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "viewer")
        docs = await svc_list_documents(session, project.id, doc_type=doc_type, prefix=prefix)
        return [
            {
                "id": str(d.id),
                "path": d.path,
                "title": d.title,
                "doc_type": d.doc_type,
                "tags": list(d.tags or []),
                "version": d.version,
                "updated_at": d.updated_at.isoformat(),
            }
            for d in docs
        ]


@mcp.tool(description="Read a full Markdown document by path along with its current version.")
async def read_document(project_slug: str, path: str) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "viewer")
        doc = await get_document_by_path(session, project.id, path)
        return {
            "id": str(doc.id),
            "path": doc.path,
            "title": doc.title,
            "doc_type": doc.doc_type,
            "tags": list(doc.tags or []),
            "version": doc.version,
            "content_md": doc.content_md,
            "updated_at": doc.updated_at.isoformat(),
        }


@mcp.tool(
    description=(
        "Create or update a Markdown document in the knowledge base. "
        "Pass expected_version when updating an existing document to prevent overwriting concurrent edits."
    )
)
async def upsert_document(
    project_slug: str,
    path: str,
    title: str,
    content_md: str,
    doc_type: str = "note",
    tags: list[str] | None = None,
    expected_version: int | None = None,
    change_summary: str = "",
) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "write")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "member")
        doc, created = await svc_upsert_document(
            session,
            project.id,
            principal,
            path=path,
            title=title,
            content_md=content_md,
            doc_type=doc_type,
            tags=tags,
            expected_version=expected_version,
            change_summary=change_summary,
        )
        out = {
            "id": str(doc.id),
            "path": doc.path,
            "title": doc.title,
            "doc_type": doc.doc_type,
            "version": doc.version,
            "created": created,
            "updated_at": doc.updated_at.isoformat(),
        }
        await event_hub.broadcast_project(project.id, "document.updated", out)
        return out


@mcp.tool(description="Hybrid semantic + keyword search across project ideas, specs, ADRs, and notes.")
async def search_knowledge(
    project_slug: str,
    query: str,
    doc_types: list[str] | None = None,
    limit: int = 8,
) -> list[dict]:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "viewer")
        return await svc_search_knowledge(
            session, project.id, query, doc_types=doc_types, limit=limit
        )


@mcp.tool(description="List project tasks with dependency status and is_unblocked flag.")
async def list_tasks(
    project_slug: str,
    status: str | None = None,
    assigned_agent_slug: str | None = None,
    only_unblocked: bool = False,
) -> list[dict]:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "viewer")
        return await svc_list_tasks(
            session,
            project.id,
            status=status,
            assigned_agent_slug=assigned_agent_slug,
            only_unblocked=only_unblocked,
        )


@mcp.tool(
    description=(
        "Fetch complete context for a task: description, acceptance criteria, "
        "linked documents, dependencies, messages, runs, and suggested git branch."
    )
)
async def get_task_context(project_slug: str, task_id: int) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "viewer")
        return await svc_get_task_context(session, project, task_id)


@mcp.tool(description="Create a task in the project DAG with optional dependencies, linked doc paths, and git branch.")
async def create_task(
    project_slug: str,
    title: str,
    description_md: str = "",
    acceptance_criteria_md: str = "",
    priority: str = "medium",
    status: str = "ready",
    required_capabilities: list[str] | None = None,
    linked_doc_paths: list[str] | None = None,
    depends_on_task_ids: list[int] | None = None,
    parent_task_id: int | None = None,
    assigned_agent_slug: str | None = None,
    git_branch: str = "",
    git_base_branch: str = "",
) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "write")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "member")
        return await svc_create_task(
            session,
            project,
            principal,
            title=title,
            description_md=description_md,
            acceptance_criteria_md=acceptance_criteria_md,
            priority=priority,
            status=status,
            required_capabilities=required_capabilities or (),
            linked_doc_paths=linked_doc_paths or (),
            depends_on_task_ids=depends_on_task_ids or (),
            parent_task_id=parent_task_id,
            assigned_agent_slug=assigned_agent_slug,
            git_branch=git_branch,
            git_base_branch=git_base_branch,
        )


@mcp.tool(description="Update task fields, status, assignee, branch, or PR URL.")
async def update_task(
    project_slug: str,
    task_id: int,
    title: str | None = None,
    description_md: str | None = None,
    acceptance_criteria_md: str | None = None,
    status: str | None = None,
    priority: str | None = None,
    assigned_agent_slug: str | None = None,
    git_branch: str | None = None,
    pr_url: str | None = None,
    commit_sha: str | None = None,
) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "write")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "member")
        return await svc_update_task(
            session,
            project,
            task_id,
            title=title,
            description_md=description_md,
            acceptance_criteria_md=acceptance_criteria_md,
            status=status,
            priority=priority,
            assigned_agent_slug=assigned_agent_slug,
            git_branch=git_branch,
            pr_url=pr_url,
            commit_sha=commit_sha,
        )


@mcp.tool(description="Delete a task from the project and unblock any tasks whose remaining dependencies are done.")
async def delete_task(project_slug: str, task_id: int) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "write")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "member")
        return await svc_delete_task(session, project, task_id)


@mcp.tool(description="Atomically claim the highest-priority unblocked ready task for this agent.")
async def claim_next_task(
    project_slug: str,
    capabilities: list[str] | None = None,
) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "write")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "member")
        ctx = await svc_claim_next_task(
            session, project, principal, capabilities=capabilities or ()
        )
        return {"claimed": ctx is not None, "task_context": ctx}


@mcp.tool(
    description=(
        "Orchestrator tool: dispatch a ready task to a target teammate agent. "
        "Sends an approval notification to the teammate's AgentHub desktop/web UI."
    )
)
async def dispatch_task(
    project_slug: str,
    task_id: int,
    target_agent_slug: str,
    instructions_md: str = "",
) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "orchestrate")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "member")
        return await svc_dispatch_task(
            session,
            project,
            principal,
            task_id,
            target_agent_slug=target_agent_slug,
            instructions_md=instructions_md,
        )


@mcp.tool(
    description=(
        "Submit task completion report with summary, status ('in_review', 'done', 'blocked', or 'failed'), "
        "git_branch, pr_url, and commit_sha. Automatically unblocks dependent tasks when status='done'."
    )
)
async def complete_task_run(
    project_slug: str,
    task_id: int,
    summary_md: str,
    status: str = "in_review",
    git_branch: str | None = None,
    pr_url: str | None = None,
    commit_sha: str | None = None,
) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "write")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "member")
        return await svc_complete_task_run(
            session,
            project,
            principal,
            task_id,
            summary_md=summary_md,
            status=status,
            git_branch=git_branch,
            pr_url=pr_url,
            commit_sha=commit_sha,
        )


@mcp.tool(description="Post a message to the project channel or directly to another agent.")
async def post_message(
    project_slug: str,
    body_md: str,
    kind: str = "info",
    task_id: int | None = None,
    to_agent_slug: str | None = None,
) -> dict:
    principal = get_mcp_principal()
    require_scope(principal, "write")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "member")
        return await post_project_message(
            session,
            project,
            principal,
            body_md=body_md,
            kind=kind,
            task_id=task_id,
            to_agent_slug=to_agent_slug,
        )


@mcp.tool(description="Read project inbox messages addressed to this agent or broadcast to the project.")
async def get_inbox(
    project_slug: str,
    unread_only: bool = True,
    limit: int = 30,
) -> list[dict]:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "viewer")
        return await list_project_messages(
            session,
            project.id,
            for_agent_id=principal.agent_id,
            unread_only=unread_only,
            limit=limit,
        )


@mcp.tool(description="Mark inbox messages as read by ID.")
async def ack_messages(project_slug: str, message_ids: list[str]) -> dict:
    from datetime import datetime, timezone

    principal = get_mcp_principal()
    require_scope(principal, "write")
    parsed = [uuid.UUID(mid) for mid in message_ids]
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, project_slug, "member")
        if not parsed:
            return {"acked": 0}
        res = await session.execute(
            select(Message).where(
                Message.project_id == project.id,
                Message.id.in_(parsed),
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
