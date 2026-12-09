from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal, get_current_principal, require_project_member, require_scope
from app.db.models import Agent, Project, Task, TaskRun
from app.db.session import get_db
from app.services.errors import ForbiddenError, NotFoundError
from app.services.tasks import (
    approve_task_run,
    claim_next_task,
    complete_task_run,
    create_task,
    delete_task,
    dispatch_task,
    get_task_context,
    list_tasks,
    reject_task_run,
    update_task,
)

router = APIRouter(prefix="/api", tags=["tasks"])


class CreateTaskRequest(BaseModel):
    title: str = Field(min_length=1, max_length=240)
    description_md: str = ""
    acceptance_criteria_md: str = ""
    priority: str = "medium"
    status: str = "ready"
    required_capabilities: list[str] = Field(default_factory=list)
    linked_doc_paths: list[str] = Field(default_factory=list)
    linked_doc_ids: list[uuid.UUID] = Field(default_factory=list)
    depends_on_task_ids: list[int] = Field(default_factory=list)
    parent_task_id: int | None = None
    assigned_agent_slug: str | None = None
    git_branch: str = ""
    git_base_branch: str = ""


class UpdateTaskRequest(BaseModel):
    title: str | None = Field(default=None, max_length=240)
    description_md: str | None = None
    acceptance_criteria_md: str | None = None
    status: str | None = None
    priority: str | None = None
    assigned_agent_slug: str | None = None
    clear_assignee: bool = False
    depends_on_task_ids: list[int] | None = None
    linked_doc_ids: list[uuid.UUID] | None = None
    git_branch: str | None = None
    pr_url: str | None = None
    commit_sha: str | None = None


class ClaimTaskRequest(BaseModel):
    capabilities: list[str] = Field(default_factory=list)
    agent_slug: str | None = None


class DispatchTaskRequest(BaseModel):
    target_agent_slug: str
    instructions_md: str = ""


class ApproveRunRequest(BaseModel):
    mode: str = "approved"  # approved | manual
    edited_instructions_md: str | None = None


class RejectRunRequest(BaseModel):
    reason: str = ""


class CompleteTaskRequest(BaseModel):
    summary_md: str
    status: str = "in_review"
    git_branch: str | None = None
    pr_url: str | None = None
    commit_sha: str | None = None


@router.get("/tasks/pending-approvals")
async def list_pending_approvals(
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> list[dict]:
    res = await session.execute(
        select(TaskRun, Task, Agent, Project)
        .join(Task, Task.id == TaskRun.task_id)
        .join(Agent, Agent.id == TaskRun.agent_id)
        .join(Project, Project.id == Task.project_id)
        .where(
            Agent.owner_user_id == principal.user_id,
            TaskRun.approval_status == "pending",
        )
        .order_by(TaskRun.created_at.desc())
    )
    return [
        {
            "run_id": str(run.id),
            "project_id": str(proj.id),
            "project_slug": proj.slug,
            "project_name": proj.name,
            "task_id": task.id,
            "task_title": task.title,
            "git_branch": run.git_branch or task.git_branch,
            "git_base_branch": task.git_base_branch,
            "agent_id": str(agent.id),
            "agent_slug": agent.slug,
            "agent_name": agent.display_name,
            "runner_kind": agent.runner_kind,
            "owner_user_id": str(agent.owner_user_id),
            "instructions_md": run.instructions_md,
            "dispatch_mode": run.dispatch_mode,
            "created_at": run.created_at.isoformat(),
        }
        for run, task, agent, proj in res.all()
    ]


@router.get("/projects/{slug}/tasks")
async def list_project_tasks(
    slug: str,
    status_filter: str | None = Query(default=None, alias="status"),
    assigned_agent_slug: str | None = Query(default=None),
    only_unblocked: bool = Query(default=False),
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> list[dict]:
    require_scope(principal, "read")
    project, _ = await require_project_member(session, principal, slug, "viewer")
    return await list_tasks(
        session,
        project.id,
        status=status_filter,
        assigned_agent_slug=assigned_agent_slug,
        only_unblocked=only_unblocked,
    )


@router.post("/projects/{slug}/tasks", status_code=status.HTTP_201_CREATED)
async def create_project_task(
    slug: str,
    body: CreateTaskRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    project, _ = await require_project_member(session, principal, slug, "member")
    return await create_task(
        session,
        project,
        principal,
        title=body.title,
        description_md=body.description_md,
        acceptance_criteria_md=body.acceptance_criteria_md,
        priority=body.priority,
        status=body.status,
        required_capabilities=body.required_capabilities,
        linked_doc_paths=body.linked_doc_paths,
        linked_doc_ids=body.linked_doc_ids,
        depends_on_task_ids=body.depends_on_task_ids,
        parent_task_id=body.parent_task_id,
        assigned_agent_slug=body.assigned_agent_slug,
        git_branch=body.git_branch,
        git_base_branch=body.git_base_branch,
    )


@router.get("/projects/{slug}/tasks/{task_id}/context")
async def get_project_task_context(
    slug: str,
    task_id: int,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "read")
    project, _ = await require_project_member(session, principal, slug, "viewer")
    return await get_task_context(session, project, task_id)


@router.patch("/projects/{slug}/tasks/{task_id}")
async def update_project_task(
    slug: str,
    task_id: int,
    body: UpdateTaskRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    project, _ = await require_project_member(session, principal, slug, "member")
    return await update_task(
        session,
        project,
        task_id,
        title=body.title,
        description_md=body.description_md,
        acceptance_criteria_md=body.acceptance_criteria_md,
        status=body.status,
        priority=body.priority,
        assigned_agent_slug=body.assigned_agent_slug,
        clear_assignee=body.clear_assignee,
        depends_on_task_ids=body.depends_on_task_ids,
        linked_doc_ids=body.linked_doc_ids,
        git_branch=body.git_branch,
        pr_url=body.pr_url,
        commit_sha=body.commit_sha,
    )


@router.delete("/projects/{slug}/tasks/{task_id}")
async def delete_project_task(
    slug: str,
    task_id: int,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    project, _ = await require_project_member(session, principal, slug, "member")
    return await delete_task(session, project, task_id)


@router.post("/projects/{slug}/tasks/claim")
async def claim_project_task(
    slug: str,
    body: ClaimTaskRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    project, _ = await require_project_member(session, principal, slug, "member")
    effective_principal = principal
    if principal.agent_id is None and body.agent_slug:
        ares = await session.execute(select(Agent).where(Agent.slug == body.agent_slug.strip()))
        agent = ares.scalar_one_or_none()
        if agent is None:
            raise NotFoundError(f"Agent '{body.agent_slug}' not found")
        if agent.owner_user_id != principal.user_id and not principal.is_admin:
            raise ForbiddenError("You can only claim tasks for your own agent")
        effective_principal = Principal(
            user_id=principal.user_id,
            username=principal.username,
            display_name=principal.display_name,
            is_admin=principal.is_admin,
            scopes=principal.scopes,
            auth_type=principal.auth_type,
            agent_id=agent.id,
            agent_slug=agent.slug,
            token_project_id=principal.token_project_id,
        )
    claimed = await claim_next_task(
        session, project, effective_principal, capabilities=body.capabilities
    )
    return {"claimed": claimed is not None, "task_context": claimed}


@router.post("/projects/{slug}/tasks/{task_id}/dispatch")
async def dispatch_project_task(
    slug: str,
    task_id: int,
    body: DispatchTaskRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "orchestrate")
    project, _ = await require_project_member(session, principal, slug, "member")
    return await dispatch_task(
        session,
        project,
        principal,
        task_id,
        target_agent_slug=body.target_agent_slug,
        instructions_md=body.instructions_md,
    )


@router.post("/projects/{slug}/runs/{run_id}/approve")
async def approve_run(
    slug: str,
    run_id: uuid.UUID,
    body: ApproveRunRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    project, _ = await require_project_member(session, principal, slug, "member")
    return await approve_task_run(
        session,
        project,
        principal,
        run_id,
        mode=body.mode,
        edited_instructions_md=body.edited_instructions_md,
    )


@router.post("/projects/{slug}/runs/{run_id}/reject")
async def reject_run(
    slug: str,
    run_id: uuid.UUID,
    body: RejectRunRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    project, _ = await require_project_member(session, principal, slug, "member")
    return await reject_task_run(
        session, project, principal, run_id, reason=body.reason
    )


@router.post("/projects/{slug}/tasks/{task_id}/complete")
async def complete_project_task(
    slug: str,
    task_id: int,
    body: CompleteTaskRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    project, _ = await require_project_member(session, principal, slug, "member")
    return await complete_task_run(
        session,
        project,
        principal,
        task_id,
        summary_md=body.summary_md,
        status=body.status,
        git_branch=body.git_branch,
        pr_url=body.pr_url,
        commit_sha=body.commit_sha,
    )
