from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal, get_current_principal, require_project_member, require_scope
from app.db.session import get_db
from app.services.events import event_hub
from app.services.knowledge import (
    delete_document,
    get_document_by_path,
    get_document_revisions,
    list_documents,
    search_knowledge,
    upsert_document,
)

router = APIRouter(prefix="/api", tags=["knowledge"])


class UpsertDocumentRequest(BaseModel):
    path: str = Field(min_length=1, max_length=300)
    title: str = Field(min_length=1, max_length=240)
    doc_type: str = "note"
    content_md: str = ""
    tags: list[str] = Field(default_factory=list)
    expected_version: int | None = None
    change_summary: str = ""


class SearchKnowledgeRequest(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    doc_types: list[str] | None = None
    limit: int = Field(default=8, ge=1, le=30)


def _doc_dict(doc, include_content: bool = True) -> dict:
    data = {
        "id": str(doc.id),
        "project_id": str(doc.project_id),
        "path": doc.path,
        "title": doc.title,
        "doc_type": doc.doc_type,
        "tags": list(doc.tags or []),
        "version": doc.version,
        "created_at": doc.created_at.isoformat(),
        "updated_at": doc.updated_at.isoformat(),
    }
    if include_content:
        data["content_md"] = doc.content_md
    return data


@router.get("/projects/{slug}/documents")
async def list_project_documents(
    slug: str,
    doc_type: str | None = Query(default=None),
    prefix: str | None = Query(default=None),
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> list[dict]:
    require_scope(principal, "read")
    project, _ = await require_project_member(session, principal, slug, "viewer")
    docs = await list_documents(session, project.id, doc_type=doc_type, prefix=prefix)
    return [_doc_dict(d, include_content=False) for d in docs]


@router.get("/projects/{slug}/documents/item")
async def read_project_document(
    slug: str,
    path: str = Query(..., min_length=1),
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "read")
    project, _ = await require_project_member(session, principal, slug, "viewer")
    doc = await get_document_by_path(session, project.id, path)
    return _doc_dict(doc, include_content=True)


@router.put("/projects/{slug}/documents/item")
async def upsert_project_document(
    slug: str,
    body: UpsertDocumentRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    project, _ = await require_project_member(session, principal, slug, "member")
    doc, created = await upsert_document(
        session,
        project.id,
        principal,
        path=body.path,
        title=body.title,
        content_md=body.content_md,
        doc_type=body.doc_type,
        tags=body.tags,
        expected_version=body.expected_version,
        change_summary=body.change_summary,
    )
    payload = _doc_dict(doc, include_content=True)
    payload["created"] = created
    await event_hub.broadcast_project(
        project.id, "document.updated", _doc_dict(doc, include_content=False)
    )
    return payload


@router.delete("/projects/{slug}/documents/item")
async def delete_project_document(
    slug: str,
    path: str = Query(..., min_length=1),
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "write")
    project, _ = await require_project_member(session, principal, slug, "member")
    await delete_document(session, project.id, path)
    await event_hub.broadcast_project(project.id, "document.deleted", {"path": path})
    return {"deleted": True, "path": path}


@router.get("/projects/{slug}/documents/revisions")
async def list_document_revisions(
    slug: str,
    path: str = Query(..., min_length=1),
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> list[dict]:
    require_scope(principal, "read")
    project, _ = await require_project_member(session, principal, slug, "viewer")
    revs = await get_document_revisions(session, project.id, path)
    return [
        {
            "id": str(r.id),
            "version": r.version,
            "content_md": r.content_md,
            "change_summary": r.change_summary,
            "author_label": r.author_label,
            "created_at": r.created_at.isoformat(),
        }
        for r in revs
    ]


@router.post("/projects/{slug}/search")
async def search_project_knowledge(
    slug: str,
    body: SearchKnowledgeRequest,
    principal: Principal = Depends(get_current_principal),
    session: AsyncSession = Depends(get_db),
) -> dict:
    require_scope(principal, "read")
    project, _ = await require_project_member(session, principal, slug, "viewer")
    hits = await search_knowledge(
        session,
        project.id,
        body.query,
        doc_types=body.doc_types,
        limit=body.limit,
    )
    return {"query": body.query, "results": hits}
