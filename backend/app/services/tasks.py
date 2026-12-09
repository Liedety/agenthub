from __future__ import annotations

import asyncio
import re
import uuid
from datetime import datetime, timezone
from typing import Sequence

from sqlalchemy import case, delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.auth.deps import Principal
from app.db.models import (
    Agent,
    Document,
    Message,
    Project,
    ProjectMember,
    Task,
    TaskDependency,
    TaskRun,
    User,
)
from app.services.errors import ConflictError, ForbiddenError, NotFoundError, ValidationError
from app.services.events import event_hub

VALID_TASK_STATUSES = frozenset(
    {"backlog", "ready", "dispatched", "in_progress", "in_review", "done", "blocked", "cancelled"}
)
VALID_PRIORITIES = frozenset({"low", "medium", "high", "urgent"})
PRIORITY_WEIGHT = {"urgent": 4, "high": 3, "medium": 2, "low": 1}


def _slugify_branch(task_id: int, title: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:40]
    return f"task/{task_id}-{slug or 'work'}"


async def _load_task_deps_map(
    session: AsyncSession, task_ids: Sequence[int]
) -> dict[int, list[tuple[int, str, str]]]:
    if not task_ids:
        return {}
    res = await session.execute(
        select(
            TaskDependency.task_id,
            Task.id,
            Task.title,
            Task.status,
        )
        .join(Task, Task.id == TaskDependency.depends_on_task_id)
        .where(TaskDependency.task_id.in_(list(task_ids)))
    )
    out: dict[int, list[tuple[int, str, str]]] = {tid: [] for tid in task_ids}
    for task_id, dep_id, dep_title, dep_status in res.all():
        out.setdefault(task_id, []).append((dep_id, dep_title, dep_status))
    return out


async def _check_dag_no_cycles(
    session: AsyncSession,
    project_id: uuid.UUID,
    task_id: int,
    new_depends_on: Sequence[int],
) -> None:
    if task_id in new_depends_on:
        raise ValidationError("A task cannot depend on itself")
    # Load all edges in project
    res = await session.execute(
        select(TaskDependency.task_id, TaskDependency.depends_on_task_id)
        .join(Task, Task.id == TaskDependency.task_id)
        .where(Task.project_id == project_id)
    )
    graph: dict[int, set[int]] = {}
    for src, dst in res.all():
        graph.setdefault(src, set()).add(dst)
    graph[task_id] = set(new_depends_on)

    # DFS from each dependency to see if we can reach task_id
    visited: set[int] = set()
    stack = list(new_depends_on)
    while stack:
        cur = stack.pop()
        if cur == task_id:
            raise ValidationError("Task dependency cycle detected")
        if cur in visited:
            continue
        visited.add(cur)
        stack.extend(graph.get(cur, set()))


async def _validate_dependencies_in_project(
    session: AsyncSession, project_id: uuid.UUID, dep_ids: Sequence[int]
) -> list[Task]:
    clean_ids = list(dict.fromkeys(dep_ids))
    if not clean_ids:
        return []
    res = await session.execute(
        select(Task).where(Task.project_id == project_id, Task.id.in_(clean_ids))
    )
    found = list(res.scalars().all())
    if len(found) != len(clean_ids):
        raise ValidationError("One or more dependency tasks were not found in this project")
    return found


async def serialize_tasks(
    session: AsyncSession, tasks: Sequence[Task]
) -> list[dict]:
    if not tasks:
        return []
    task_ids = [t.id for t in tasks]
    deps_map = await _load_task_deps_map(session, task_ids)

    agent_ids = {t.assigned_agent_id for t in tasks if t.assigned_agent_id is not None}
    agents_map: dict[uuid.UUID, Agent] = {}
    if agent_ids:
        ares = await session.execute(select(Agent).where(Agent.id.in_(list(agent_ids))))
        agents_map = {a.id: a for a in ares.scalars().all()}

    runs_res = await session.execute(
        select(TaskRun)
        .where(TaskRun.task_id.in_(task_ids))
        .order_by(TaskRun.created_at.desc())
    )
    latest_run_by_task: dict[int, TaskRun] = {}
    for run in runs_res.scalars().all():
        if run.task_id not in latest_run_by_task:
            latest_run_by_task[run.task_id] = run

    result: list[dict] = []
    for t in tasks:
        deps = deps_map.get(t.id, [])
        unfinished = [d_id for d_id, _, d_status in deps if d_status != "done"]
        assignee = agents_map.get(t.assigned_agent_id) if t.assigned_agent_id else None
        latest_run = latest_run_by_task.get(t.id)
        result.append(
            {
                "id": t.id,
                "project_id": str(t.project_id),
                "parent_task_id": t.parent_task_id,
                "title": t.title,
                "description_md": t.description_md,
                "acceptance_criteria_md": t.acceptance_criteria_md,
                "status": t.status,
                "priority": t.priority,
                "required_capabilities": list(t.required_capabilities or []),
                "linked_doc_ids": [str(x) for x in (t.linked_doc_ids or [])],
                "depends_on": [
                    {"id": d_id, "title": d_title, "status": d_status}
                    for d_id, d_title, d_status in deps
                ],
                "is_unblocked": len(unfinished) == 0,
                "assigned_agent_id": str(t.assigned_agent_id) if t.assigned_agent_id else None,
                "assigned_agent_slug": assignee.slug if assignee else None,
                "assigned_agent_name": assignee.display_name if assignee else None,
                "git_branch": t.git_branch,
                "git_base_branch": t.git_base_branch,
                "pr_url": t.pr_url,
                "commit_sha": t.commit_sha,
                "latest_run": (
                    {
                        "id": str(latest_run.id),
                        "agent_id": str(latest_run.agent_id),
                        "approval_status": latest_run.approval_status,
                        "status": latest_run.status,
                        "dispatch_mode": latest_run.dispatch_mode,
                        "summary_md": latest_run.summary_md,
                        "created_at": latest_run.created_at.isoformat(),
                    }
                    if latest_run
                    else None
                ),
                "created_at": t.created_at.isoformat(),
                "updated_at": t.updated_at.isoformat(),
            }
        )
    return result


async def list_tasks(
    session: AsyncSession,
    project_id: uuid.UUID,
    *,
    status: str | None = None,
    assigned_agent_slug: str | None = None,
    only_unblocked: bool = False,
) -> list[dict]:
    stmt = select(Task).where(Task.project_id == project_id)
    if status:
        stmt = stmt.where(Task.status == status)
    if assigned_agent_slug:
        ares = await session.execute(select(Agent.id).where(Agent.slug == assigned_agent_slug))
        aid = ares.scalar_one_or_none()
        if aid is None:
            return []
        stmt = stmt.where(Task.assigned_agent_id == aid)
    stmt = stmt.order_by(Task.id.asc())
    tasks = list((await session.execute(stmt)).scalars().all())
    items = await serialize_tasks(session, tasks)
    if only_unblocked:
        items = [i for i in items if i["is_unblocked"]]
    return items


async def _get_task(
    session: AsyncSession, project_id: uuid.UUID, task_id: int
) -> Task:
    res = await session.execute(
        select(Task).where(Task.project_id == project_id, Task.id == task_id)
    )
    task = res.scalar_one_or_none()
    if task is None:
        raise NotFoundError(f"Task #{task_id} not found")
    return task


async def get_task_context(
    session: AsyncSession, project: Project, task_id: int
) -> dict:
    task = await _get_task(session, project.id, task_id)
    serialized = (await serialize_tasks(session, [task]))[0]

    docs: list[dict] = []
    if task.linked_doc_ids:
        dres = await session.execute(
            select(Document).where(
                Document.project_id == project.id,
                Document.id.in_(list(task.linked_doc_ids)),
            )
        )
        for doc in dres.scalars().all():
            docs.append(
                {
                    "id": str(doc.id),
                    "path": doc.path,
                    "title": doc.title,
                    "doc_type": doc.doc_type,
                    "version": doc.version,
                    "content_md": doc.content_md,
                }
            )

    mres = await session.execute(
        select(Message)
        .where(Message.project_id == project.id, Message.task_id == task.id)
        .order_by(Message.created_at.desc())
        .limit(20)
    )
    msgs = [
        {
            "id": str(m.id),
            "kind": m.kind,
            "body_md": m.body_md,
            "from_agent_id": str(m.from_agent_id) if m.from_agent_id else None,
            "from_user_id": str(m.from_user_id) if m.from_user_id else None,
            "created_at": m.created_at.isoformat(),
        }
        for m in reversed(list(mres.scalars().all()))
    ]

    rres = await session.execute(
        select(TaskRun)
        .where(TaskRun.task_id == task.id)
        .order_by(TaskRun.created_at.desc())
        .limit(10)
    )
    runs = [
        {
            "id": str(r.id),
            "agent_id": str(r.agent_id),
            "dispatch_mode": r.dispatch_mode,
            "approval_status": r.approval_status,
            "status": r.status,
            "instructions_md": r.instructions_md,
            "summary_md": r.summary_md,
            "git_branch": r.git_branch,
            "pr_url": r.pr_url,
            "commit_sha": r.commit_sha,
            "created_at": r.created_at.isoformat(),
        }
        for r in rres.scalars().all()
    ]

    return {
        "project": {
            "id": str(project.id),
            "slug": project.slug,
            "name": project.name,
            "git_remote_url": project.git_remote_url,
            "default_branch": project.default_branch,
        },
        "task": serialized,
        "linked_documents": docs,
        "messages": msgs,
        "runs": runs,
        "git_checkout_command": (
            f"git checkout -b {task.git_branch} {task.git_base_branch}"
            if task.git_branch
            else ""
        ),
    }


async def _resolve_agent_by_slug(
    session: AsyncSession, project_id: uuid.UUID, slug: str | None
) -> Agent | None:
    if not slug:
        return None
    res = await session.execute(select(Agent).where(Agent.slug == slug.strip()))
    agent = res.scalar_one_or_none()
    if agent is None:
        raise NotFoundError(f"Agent '{slug}' not found")
    # Ensure agent owner is a member of this project
    mres = await session.execute(
        select(ProjectMember).where(
            ProjectMember.project_id == project_id,
            ProjectMember.user_id == agent.owner_user_id,
        )
    )
    if mres.scalar_one_or_none() is None:
        raise ForbiddenError(f"Agent '{slug}' owner is not a member of this project")
    return agent


async def create_task(
    session: AsyncSession,
    project: Project,
    principal: Principal,
    *,
    title: str,
    description_md: str = "",
    acceptance_criteria_md: str = "",
    priority: str = "medium",
    status: str = "ready",
    required_capabilities: Sequence[str] = (),
    linked_doc_paths: Sequence[str] = (),
    linked_doc_ids: Sequence[uuid.UUID] = (),
    depends_on_task_ids: Sequence[int] = (),
    parent_task_id: int | None = None,
    assigned_agent_slug: str | None = None,
    git_branch: str = "",
    git_base_branch: str = "",
) -> dict:
    if status not in VALID_TASK_STATUSES:
        raise ValidationError(f"Invalid task status '{status}'")
    if priority not in VALID_PRIORITIES:
        raise ValidationError(f"Invalid priority '{priority}'")

    dep_tasks = await _validate_dependencies_in_project(session, project.id, depends_on_task_ids)
    effective_status = status
    if dep_tasks and any(d.status != "done" for d in dep_tasks) and status == "ready":
        effective_status = "blocked"

    resolved_doc_ids: list[uuid.UUID] = list(dict.fromkeys(linked_doc_ids))
    if linked_doc_paths:
        clean_paths = [p.strip().lstrip("/") for p in linked_doc_paths if p.strip()]
        if clean_paths:
            dres = await session.execute(
                select(Document.id).where(
                    Document.project_id == project.id,
                    Document.path.in_(clean_paths),
                )
            )
            for did in dres.scalars().all():
                if did not in resolved_doc_ids:
                    resolved_doc_ids.append(did)

    assignee = await _resolve_agent_by_slug(session, project.id, assigned_agent_slug)
    if parent_task_id is not None:
        await _get_task(session, project.id, parent_task_id)

    task = Task(
        project_id=project.id,
        parent_task_id=parent_task_id,
        title=title.strip()[:240],
        description_md=description_md,
        acceptance_criteria_md=acceptance_criteria_md,
        status=effective_status,
        priority=priority,
        required_capabilities=[c.strip() for c in required_capabilities if c.strip()],
        linked_doc_ids=resolved_doc_ids,
        assigned_agent_id=assignee.id if assignee else None,
        created_by_agent_id=principal.agent_id,
        created_by_user_id=principal.user_id,
        git_branch=git_branch.strip(),
        git_base_branch=git_base_branch.strip() or project.default_branch or "main",
    )
    session.add(task)
    await session.flush()

    if not task.git_branch:
        task.git_branch = _slugify_branch(task.id, task.title)

    for dep in dep_tasks:
        session.add(TaskDependency(task_id=task.id, depends_on_task_id=dep.id))

    await session.commit()
    await session.refresh(task)
    payload = (await serialize_tasks(session, [task]))[0]
    await event_hub.broadcast_project(project.id, "task.created", payload)
    return payload


async def _unblock_dependents(session: AsyncSession, project_id: uuid.UUID, completed_task_id: int) -> list[int]:
    dep_res = await session.execute(
        select(TaskDependency.task_id).where(TaskDependency.depends_on_task_id == completed_task_id)
    )
    candidate_ids = [r[0] for r in dep_res.all()]
    if not candidate_ids:
        return []

    unblocked_ids: list[int] = []
    deps_map = await _load_task_deps_map(session, candidate_ids)
    tres = await session.execute(select(Task).where(Task.id.in_(candidate_ids)))
    for t in tres.scalars().all():
        if t.status in ("blocked", "backlog"):
            deps = deps_map.get(t.id, [])
            if all(d_status == "done" for _, _, d_status in deps):
                t.status = "ready"
                t.updated_at = datetime.now(timezone.utc)
                unblocked_ids.append(t.id)
    return unblocked_ids


async def update_task(
    session: AsyncSession,
    project: Project,
    task_id: int,
    *,
    title: str | None = None,
    description_md: str | None = None,
    acceptance_criteria_md: str | None = None,
    status: str | None = None,
    priority: str | None = None,
    assigned_agent_slug: str | None = None,
    clear_assignee: bool = False,
    depends_on_task_ids: Sequence[int] | None = None,
    linked_doc_ids: Sequence[uuid.UUID] | None = None,
    git_branch: str | None = None,
    pr_url: str | None = None,
    commit_sha: str | None = None,
) -> dict:
    task = await _get_task(session, project.id, task_id)

    if depends_on_task_ids is not None:
        dep_tasks = await _validate_dependencies_in_project(session, project.id, depends_on_task_ids)
        await _check_dag_no_cycles(session, project.id, task.id, [d.id for d in dep_tasks])
        existing_deps = await session.execute(
            select(TaskDependency).where(TaskDependency.task_id == task.id)
        )
        for row in existing_deps.scalars().all():
            await session.delete(row)
        await session.flush()
        for dep in dep_tasks:
            session.add(TaskDependency(task_id=task.id, depends_on_task_id=dep.id))

    if title is not None:
        task.title = title.strip()[:240]
    if description_md is not None:
        task.description_md = description_md
    if acceptance_criteria_md is not None:
        task.acceptance_criteria_md = acceptance_criteria_md
    if priority is not None:
        if priority not in VALID_PRIORITIES:
            raise ValidationError(f"Invalid priority '{priority}'")
        task.priority = priority
    if clear_assignee:
        task.assigned_agent_id = None
    elif assigned_agent_slug is not None:
        assignee = await _resolve_agent_by_slug(session, project.id, assigned_agent_slug)
        task.assigned_agent_id = assignee.id if assignee else None
    if linked_doc_ids is not None:
        task.linked_doc_ids = list(dict.fromkeys(linked_doc_ids))
    if git_branch is not None:
        task.git_branch = git_branch.strip()
    if pr_url is not None:
        task.pr_url = pr_url.strip()
    if commit_sha is not None:
        task.commit_sha = commit_sha.strip()

    unblocked: list[int] = []
    if status is not None:
        if status not in VALID_TASK_STATUSES:
            raise ValidationError(f"Invalid task status '{status}'")
        if status == "ready":
            deps_map = await _load_task_deps_map(session, [task.id])
            if any(d_status != "done" for _, _, d_status in deps_map.get(task.id, [])):
                raise ConflictError("Cannot mark task 'ready' while dependencies are incomplete")
        task.status = status
        if status == "done":
            unblocked = await _unblock_dependents(session, project.id, task.id)

    task.updated_at = datetime.now(timezone.utc)
    await session.commit()
    await session.refresh(task)
    payload = (await serialize_tasks(session, [task]))[0]
    payload["unblocked_task_ids"] = unblocked
    await event_hub.broadcast_project(project.id, "task.updated", payload)
    return payload


async def delete_task(
    session: AsyncSession, project: Project, task_id: int
) -> dict:
    task = await _get_task(session, project.id, task_id)

    dep_res = await session.execute(
        select(TaskDependency.task_id).where(TaskDependency.depends_on_task_id == task.id)
    )
    dependent_ids = list(dict.fromkeys(r[0] for r in dep_res.all()))

    await session.execute(
        delete(TaskDependency).where(
            (TaskDependency.task_id == task.id) | (TaskDependency.depends_on_task_id == task.id)
        )
    )
    await session.execute(delete(TaskRun).where(TaskRun.task_id == task.id))
    await session.execute(
        update(Message).where(Message.task_id == task.id).values(task_id=None)
    )
    await session.execute(
        update(Task).where(Task.parent_task_id == task.id).values(parent_task_id=None)
    )
    await session.delete(task)
    await session.flush()

    unblocked_ids: list[int] = []
    unblocked_tasks: list[Task] = []
    if dependent_ids:
        deps_map = await _load_task_deps_map(session, dependent_ids)
        tres = await session.execute(select(Task).where(Task.id.in_(dependent_ids)))
        now = datetime.now(timezone.utc)
        for dep_task in tres.scalars().all():
            if dep_task.status in ("blocked", "backlog"):
                deps = deps_map.get(dep_task.id, [])
                if all(d_status == "done" for _, _, d_status in deps):
                    dep_task.status = "ready"
                    dep_task.updated_at = now
                    unblocked_ids.append(dep_task.id)
                    unblocked_tasks.append(dep_task)

    await session.commit()

    payload = {
        "deleted": True,
        "id": task_id,
        "project_id": str(project.id),
        "unblocked_task_ids": unblocked_ids,
    }
    await event_hub.broadcast_project(project.id, "task.deleted", payload)
    if unblocked_tasks:
        for t in unblocked_tasks:
            await session.refresh(t)
        for item in await serialize_tasks(session, unblocked_tasks):
            await event_hub.broadcast_project(project.id, "task.updated", item)
    return payload


_CLAIM_LOCK = asyncio.Lock()


async def _claim_next_task_impl(
    session: AsyncSession,
    project: Project,
    principal: Principal,
    *,
    capabilities: Sequence[str] = (),
) -> dict | None:
    priority_rank = case(
        (Task.priority == "urgent", 4),
        (Task.priority == "high", 3),
        (Task.priority == "medium", 2),
        else_=1,
    )
    dep_task = aliased(Task)
    unfinished_dep = (
        select(TaskDependency.task_id)
        .join(dep_task, dep_task.id == TaskDependency.depends_on_task_id)
        .where(TaskDependency.task_id == Task.id, dep_task.status != "done")
        .exists()
    )

    is_pg = session.get_bind().dialect.name == "postgresql"
    stmt = (
        select(Task)
        .where(
            Task.project_id == project.id,
            Task.status == "ready",
            (Task.assigned_agent_id.is_(None)) | (Task.assigned_agent_id == principal.agent_id),
            ~unfinished_dep,
        )
        .order_by(priority_rank.desc(), Task.id.asc())
        .limit(10)
    )
    if is_pg:
        stmt = stmt.with_for_update(skip_locked=True)
    candidates = list((await session.execute(stmt)).scalars().all())
    cap_set = {c.strip().lower() for c in capabilities if c.strip()}

    chosen: Task | None = None
    for cand in candidates:
        req = {c.strip().lower() for c in (cand.required_capabilities or []) if c.strip()}
        if not req or not cap_set or req.issubset(cap_set):
            chosen = cand
            break

    if chosen is None:
        return None

    chosen_id = chosen.id
    now = datetime.now(timezone.utc)
    upd = await session.execute(
        update(Task)
        .where(Task.id == chosen_id, Task.status == "ready")
        .values(assigned_agent_id=principal.agent_id, status="in_progress", updated_at=now)
    )
    if upd.rowcount != 1:
        await session.rollback()
        return None

    run = TaskRun(
        id=uuid.uuid4(),
        task_id=chosen_id,
        agent_id=principal.agent_id,
        requested_by_agent_id=None,
        requested_by_user_id=principal.user_id,
        dispatch_mode="mcp_pull",
        approval_status="approved",
        status="running",
        git_branch=chosen.git_branch,
        started_at=now,
    )
    session.add(run)
    await session.commit()
    await session.refresh(chosen)
    ctx = await get_task_context(session, project, chosen_id)
    ctx["run_id"] = str(run.id)
    await event_hub.broadcast_project(project.id, "task.updated", ctx["task"])
    return ctx


async def claim_next_task(
    session: AsyncSession,
    project: Project,
    principal: Principal,
    *,
    capabilities: Sequence[str] = (),
) -> dict | None:
    if principal.agent_id is None:
        raise ForbiddenError("Only an agent token can claim tasks atomically")
    if session.get_bind().dialect.name == "sqlite":
        async with _CLAIM_LOCK:
            return await _claim_next_task_impl(
                session, project, principal, capabilities=capabilities
            )
    return await _claim_next_task_impl(
        session, project, principal, capabilities=capabilities
    )


async def build_dispatch_prompt(
    session: AsyncSession, project: Project, task: Task, instructions_md: str
) -> str:
    lines = [
        f"Project: {project.name} ({project.slug})",
        f"Task #{task.id}: {task.title}",
        f"Branch: {task.git_branch} (base: {task.git_base_branch})",
        "",
    ]
    if instructions_md.strip():
        lines.extend(["Orchestrator instructions:", instructions_md.strip(), ""])
    if task.description_md.strip():
        lines.extend(["Description:", task.description_md.strip(), ""])
    if task.acceptance_criteria_md.strip():
        lines.extend(["Acceptance Criteria:", task.acceptance_criteria_md.strip(), ""])
    if task.linked_doc_ids:
        dres = await session.execute(
            select(Document.path, Document.title, Document.version).where(
                Document.id.in_(list(task.linked_doc_ids))
            )
        )
        doc_refs = dres.all()
        if doc_refs:
            lines.append("Linked Hub Documents (read via MCP read_document / get_task_context):")
            for path, title, ver in doc_refs:
                lines.append(f"- {path} (v{ver}): {title}")
            lines.append("")
    lines.append(
        f"Workflow: Use AgentHub MCP get_task_context(project_slug='{project.slug}', task_id={task.id}), "
        f"work on git branch '{task.git_branch}', and report completion via complete_task_run."
    )
    return "\n".join(lines)


async def dispatch_task(
    session: AsyncSession,
    project: Project,
    principal: Principal,
    task_id: int,
    *,
    target_agent_slug: str,
    instructions_md: str = "",
) -> dict:
    task = await _get_task(session, project.id, task_id)
    deps_map = await _load_task_deps_map(session, [task.id])
    if any(d_status != "done" for _, _, d_status in deps_map.get(task.id, [])):
        raise ConflictError("Cannot dispatch task before its dependencies are done")

    target_agent = await _resolve_agent_by_slug(session, project.id, target_agent_slug)
    assert target_agent is not None

    prompt_text = await build_dispatch_prompt(session, project, task, instructions_md)
    dispatch_mode = "tauri_push" if event_hub.is_runner_connected(target_agent.id) else "ui_manual"

    run = TaskRun(
        id=uuid.uuid4(),
        task_id=task.id,
        agent_id=target_agent.id,
        requested_by_agent_id=principal.agent_id,
        requested_by_user_id=principal.user_id,
        dispatch_mode=dispatch_mode,
        approval_status="pending",
        instructions_md=prompt_text,
        status="queued",
        git_branch=task.git_branch,
    )
    session.add(run)
    task.assigned_agent_id = target_agent.id
    task.status = "dispatched"
    task.updated_at = datetime.now(timezone.utc)
    await session.commit()
    await session.refresh(run)

    dispatch_payload = {
        "run_id": str(run.id),
        "project_id": str(project.id),
        "project_slug": project.slug,
        "project_name": project.name,
        "task_id": task.id,
        "task_title": task.title,
        "git_branch": task.git_branch,
        "git_base_branch": task.git_base_branch,
        "agent_id": str(target_agent.id),
        "agent_slug": target_agent.slug,
        "agent_name": target_agent.display_name,
        "runner_kind": target_agent.runner_kind,
        "owner_user_id": str(target_agent.owner_user_id),
        "instructions_md": prompt_text,
        "dispatch_mode": dispatch_mode,
    }
    await event_hub.send_to_user(
        target_agent.owner_user_id, "task.dispatch_requested", dispatch_payload
    )
    await event_hub.send_to_runner(
        target_agent.id, "task.dispatch_requested", dispatch_payload
    )
    await event_hub.broadcast_project(
        project.id, "task.updated", (await serialize_tasks(session, [task]))[0]
    )
    return dispatch_payload


async def approve_task_run(
    session: AsyncSession,
    project: Project,
    principal: Principal,
    run_id: uuid.UUID,
    *,
    mode: str = "approved",  # "approved" | "manual"
    edited_instructions_md: str | None = None,
) -> dict:
    res = await session.execute(
        select(TaskRun)
        .join(Task, Task.id == TaskRun.task_id)
        .where(Task.project_id == project.id, TaskRun.id == run_id)
    )
    run = res.scalar_one_or_none()
    if run is None:
        raise NotFoundError("Task run not found")

    agent_res = await session.execute(select(Agent).where(Agent.id == run.agent_id))
    agent = agent_res.scalar_one_or_none()
    if agent is None:
        raise NotFoundError("Agent not found")
    if agent.owner_user_id != principal.user_id and not principal.is_admin:
        # Also allow project admin
        mres = await session.execute(
            select(ProjectMember).where(
                ProjectMember.project_id == project.id,
                ProjectMember.user_id == principal.user_id,
                ProjectMember.role == "admin",
            )
        )
        if mres.scalar_one_or_none() is None:
            raise ForbiddenError("Only the target agent owner or project admin can approve")

    task = await _get_task(session, project.id, run.task_id)
    if edited_instructions_md is not None:
        run.instructions_md = edited_instructions_md
    run.approval_status = "manual" if mode == "manual" else "approved"
    run.status = "running"
    run.started_at = datetime.now(timezone.utc)
    task.status = "in_progress"
    task.updated_at = datetime.now(timezone.utc)
    await session.commit()

    payload = {
        "run_id": str(run.id),
        "task_id": task.id,
        "project_slug": project.slug,
        "approval_status": run.approval_status,
        "status": run.status,
        "instructions_md": run.instructions_md,
        "git_branch": run.git_branch,
        "git_base_branch": task.git_base_branch,
        "runner_kind": agent.runner_kind,
        "agent_slug": agent.slug,
    }
    await event_hub.send_to_runner(agent.id, "task.run_approved", payload)
    await event_hub.broadcast_project(
        project.id, "task.updated", (await serialize_tasks(session, [task]))[0]
    )
    return payload


async def reject_task_run(
    session: AsyncSession,
    project: Project,
    principal: Principal,
    run_id: uuid.UUID,
    *,
    reason: str = "",
) -> dict:
    res = await session.execute(
        select(TaskRun)
        .join(Task, Task.id == TaskRun.task_id)
        .where(Task.project_id == project.id, TaskRun.id == run_id)
    )
    run = res.scalar_one_or_none()
    if run is None:
        raise NotFoundError("Task run not found")

    task = await _get_task(session, project.id, run.task_id)
    run.approval_status = "rejected"
    run.rejection_reason = reason.strip()
    run.status = "cancelled"
    run.finished_at = datetime.now(timezone.utc)
    task.status = "ready"
    task.updated_at = datetime.now(timezone.utc)

    msg = Message(
        id=uuid.uuid4(),
        project_id=project.id,
        task_id=task.id,
        from_user_id=principal.user_id,
        to_agent_id=run.requested_by_agent_id,
        kind="blocker",
        body_md=f"Dispatch for task #{task.id} rejected by {principal.username}. Reason: {reason or 'none given'}",
    )
    session.add(msg)
    await session.commit()
    await event_hub.broadcast_project(
        project.id, "task.updated", (await serialize_tasks(session, [task]))[0]
    )
    return {"run_id": str(run.id), "status": "cancelled", "approval_status": "rejected"}


async def complete_task_run(
    session: AsyncSession,
    project: Project,
    principal: Principal,
    task_id: int,
    *,
    summary_md: str,
    status: str = "in_review",  # "in_review" | "done" | "blocked" | "failed"
    git_branch: str | None = None,
    pr_url: str | None = None,
    commit_sha: str | None = None,
) -> dict:
    if status not in {"in_review", "done", "blocked", "failed"}:
        raise ValidationError("Completion status must be in_review, done, blocked, or failed")

    task = await _get_task(session, project.id, task_id)
    rres = await session.execute(
        select(TaskRun)
        .where(TaskRun.task_id == task.id)
        .order_by(TaskRun.created_at.desc())
        .limit(1)
    )
    run = rres.scalar_one_or_none()

    now = datetime.now(timezone.utc)
    if run is not None:
        run.summary_md = summary_md
        run.status = "failed" if status == "failed" else "completed"
        if git_branch:
            run.git_branch = git_branch.strip()
        if pr_url:
            run.pr_url = pr_url.strip()
        if commit_sha:
            run.commit_sha = commit_sha.strip()
        run.finished_at = now

    task.status = "blocked" if status == "failed" else status
    if git_branch:
        task.git_branch = git_branch.strip()
    if pr_url:
        task.pr_url = pr_url.strip()
    if commit_sha:
        task.commit_sha = commit_sha.strip()
    task.updated_at = now

    unblocked_ids: list[int] = []
    if task.status == "done":
        unblocked_ids = await _unblock_dependents(session, project.id, task.id)

    # Notify requester / orchestrator (never notify self)
    to_agent_id = (run.requested_by_agent_id if run else None) or task.created_by_agent_id
    if to_agent_id == principal.agent_id:
        to_agent_id = None
    actor = f"agent:{principal.agent_slug}" if principal.agent_slug else f"user:{principal.username}"
    msg = Message(
        id=uuid.uuid4(),
        project_id=project.id,
        task_id=task.id,
        from_user_id=principal.user_id,
        from_agent_id=principal.agent_id,
        to_agent_id=to_agent_id,
        kind="review_request" if task.status == "in_review" else "handoff",
        body_md=(
            f"Task #{task.id} ({task.title}) updated to `{task.status}` by {actor}.\n\n"
            f"{summary_md}"
        ),
    )
    session.add(msg)
    await session.commit()

    serialized = (await serialize_tasks(session, [task]))[0]
    serialized["unblocked_task_ids"] = unblocked_ids
    await event_hub.broadcast_project(project.id, "task.updated", serialized)
    await event_hub.broadcast_project(
        project.id,
        "message.created",
        {
            "id": str(msg.id),
            "task_id": task.id,
            "kind": msg.kind,
            "body_md": msg.body_md,
            "created_at": msg.created_at.isoformat() if msg.created_at else now.isoformat(),
        },
    )
    return serialized
