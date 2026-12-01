from __future__ import annotations

import json

from app.auth.deps import require_project_member, require_scope
from app.db.session import get_session_factory
from app.mcp_server.server import get_mcp_principal, mcp
from app.services.knowledge import get_document_by_path
from app.services.projects import get_project_overview
from app.services.tasks import get_task_context


@mcp.resource(
    "agenthub://projects/{slug}/overview",
    name="project_overview",
    description="JSON summary of project vision, docs, task counts, and agents.",
    mime_type="application/json",
)
async def resource_project_overview(slug: str) -> str:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, slug, "viewer")
        data = await get_project_overview(session, project)
        return json.dumps(data, indent=2, ensure_ascii=False)


@mcp.resource(
    "agenthub://projects/{slug}/docs/{+path}",
    name="project_document",
    description="Markdown content of a project knowledge document.",
    mime_type="text/markdown",
)
async def resource_project_document(slug: str, path: str) -> str:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, slug, "viewer")
        doc = await get_document_by_path(session, project.id, path)
        return f"# {doc.title} (v{doc.version}, {doc.doc_type})\n\n{doc.content_md}"


@mcp.resource(
    "agenthub://projects/{slug}/tasks/{task_id}",
    name="project_task",
    description="JSON task context including linked documents and dependencies.",
    mime_type="application/json",
)
async def resource_project_task(slug: str, task_id: str) -> str:
    principal = get_mcp_principal()
    require_scope(principal, "read")
    async with get_session_factory()() as session:
        project, _ = await require_project_member(session, principal, slug, "viewer")
        data = await get_task_context(session, project, int(task_id))
        return json.dumps(data, indent=2, ensure_ascii=False)
