from __future__ import annotations

import math
import re
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any, Sequence

from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal
from app.db.models import Document, DocumentChunk, DocumentRevision
from app.services.chunker import chunk_markdown
from app.services.embeddings import get_embedding_provider
from app.services.errors import ConflictError, NotFoundError, ValidationError

VALID_DOC_TYPES = frozenset({"idea", "architecture", "spec", "adr", "note", "runbook"})
_SEARCH_TOKEN_RE = re.compile(r"[0-9A-Za-zА-Яа-яЁё_]+")


def _is_sqlite(session: AsyncSession) -> bool:
    return session.get_bind().dialect.name == "sqlite"


def _normalize_doc_path(path: str) -> str:
    cleaned = path.strip().lstrip("/").replace("\\", "/")
    if not cleaned or ".." in cleaned.split("/"):
        raise ValidationError(f"Invalid document path: '{path}'")
    return cleaned


async def list_documents(
    session: AsyncSession,
    project_id: uuid.UUID,
    doc_type: str | None = None,
    prefix: str | None = None,
) -> list[Document]:
    stmt = select(Document).where(Document.project_id == project_id)
    if doc_type:
        stmt = stmt.where(Document.doc_type == doc_type)
    if prefix:
        norm = prefix.strip().lstrip("/")
        stmt = stmt.where(Document.path.startswith(norm))
    stmt = stmt.order_by(Document.doc_type, Document.path)
    res = await session.execute(stmt)
    return list(res.scalars().all())


async def get_document_by_path(
    session: AsyncSession,
    project_id: uuid.UUID,
    path: str,
) -> Document:
    norm = _normalize_doc_path(path)
    res = await session.execute(
        select(Document).where(Document.project_id == project_id, Document.path == norm)
    )
    doc = res.scalar_one_or_none()
    if doc is None:
        raise NotFoundError(f"Document '{norm}' not found")
    return doc


async def get_document_revisions(
    session: AsyncSession,
    project_id: uuid.UUID,
    path: str,
) -> list[DocumentRevision]:
    doc = await get_document_by_path(session, project_id, path)
    res = await session.execute(
        select(DocumentRevision)
        .where(DocumentRevision.document_id == doc.id)
        .order_by(DocumentRevision.version.desc())
        .limit(30)
    )
    return list(res.scalars().all())


async def upsert_document(
    session: AsyncSession,
    project_id: uuid.UUID,
    principal: Principal,
    *,
    path: str,
    title: str,
    content_md: str,
    doc_type: str = "note",
    tags: Sequence[str] | None = None,
    expected_version: int | None = None,
    change_summary: str = "",
) -> tuple[Document, bool]:
    norm_path = _normalize_doc_path(path)
    if doc_type not in VALID_DOC_TYPES:
        raise ValidationError(f"Unsupported doc_type '{doc_type}'")
    clean_title = title.strip() or norm_path.rsplit("/", 1)[-1]
    clean_tags = sorted({t.strip() for t in (tags or []) if t.strip()})
    author_label = (
        f"agent:{principal.agent_slug}" if principal.agent_slug else f"user:{principal.username}"
    )

    res = await session.execute(
        select(Document).where(Document.project_id == project_id, Document.path == norm_path)
    )
    doc = res.scalar_one_or_none()
    created = False

    if doc is None:
        if expected_version not in (None, 0):
            raise ConflictError(
                f"Document '{norm_path}' does not exist yet (expected_version={expected_version})",
                detail={"current_version": 0},
            )
        doc = Document(
            id=uuid.uuid4(),
            project_id=project_id,
            path=norm_path,
            title=clean_title,
            doc_type=doc_type,
            content_md=content_md,
            tags=clean_tags,
            version=1,
            updated_by_user_id=principal.user_id,
            updated_by_agent_id=principal.agent_id,
        )
        session.add(doc)
        await session.flush()
        created = True
    else:
        if expected_version is not None and doc.version != expected_version:
            raise ConflictError(
                f"Version conflict on '{norm_path}': expected {expected_version}, current {doc.version}",
                detail={"current_version": doc.version, "expected_version": expected_version},
            )
        doc.title = clean_title
        doc.doc_type = doc_type
        doc.content_md = content_md
        doc.tags = clean_tags
        doc.version += 1
        doc.updated_by_user_id = principal.user_id
        doc.updated_by_agent_id = principal.agent_id
        doc.updated_at = datetime.now(timezone.utc)
        await session.flush()

    session.add(
        DocumentRevision(
            id=uuid.uuid4(),
            document_id=doc.id,
            version=doc.version,
            content_md=content_md,
            change_summary=change_summary.strip()[:400],
            author_label=author_label[:120],
        )
    )

    # Re-chunk and embed
    await session.execute(delete(DocumentChunk).where(DocumentChunk.document_id == doc.id))
    chunks = chunk_markdown(content_md=content_md, title=clean_title)
    provider = get_embedding_provider()
    texts_to_embed = [f"{doc.title}\n{c.heading}\n{c.content}".strip() for c in chunks]
    embeddings = await provider.embed_passages(texts_to_embed)
    sqlite_mode = _is_sqlite(session)

    for chunk, vec in zip(chunks, embeddings, strict=True):
        searchable = f"{doc.title}\n{doc.path}\n{chunk.heading}\n{chunk.content}"
        tsv_value = searchable.lower() if sqlite_mode else func.to_tsvector("simple", searchable)
        session.add(
            DocumentChunk(
                id=uuid.uuid4(),
                document_id=doc.id,
                project_id=project_id,
                chunk_index=chunk.chunk_index,
                heading=chunk.heading[:500],
                content=chunk.content,
                tsv=tsv_value,
                embedding=vec,
            )
        )

    await session.commit()
    await session.refresh(doc)
    return doc, created


async def delete_document(
    session: AsyncSession,
    project_id: uuid.UUID,
    path: str,
) -> None:
    doc = await get_document_by_path(session, project_id, path)
    await session.delete(doc)
    await session.commit()


def _cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    dot = 0.0
    na = 0.0
    nb = 0.0
    for x, y in zip(a, b):
        xf = float(x)
        yf = float(y)
        dot += xf * yf
        na += xf * xf
        nb += yf * yf
    denom = math.sqrt(na) * math.sqrt(nb)
    return dot / denom if denom > 0.0 else 0.0


def _fuse_rrf(vec_rows: Sequence[Any], fts_rows: Sequence[Any], limit: int) -> list[dict]:
    rrf_k = 60.0
    combined: dict[uuid.UUID, dict] = {}

    for rank, row in enumerate(vec_rows, start=1):
        entry = combined.setdefault(
            row.id,
            {
                "chunk_id": str(row.id),
                "document_id": str(row.document_id),
                "path": row.path,
                "title": row.title,
                "doc_type": row.doc_type,
                "version": row.version,
                "heading": row.heading,
                "excerpt": row.content[:500],
                "vec_similarity": float(row.vec_sim or 0.0),
                "fts_match": False,
                "score": 0.0,
            },
        )
        entry["score"] += 1.0 / (rrf_k + rank)

    for rank, row in enumerate(fts_rows, start=1):
        entry = combined.setdefault(
            row.id,
            {
                "chunk_id": str(row.id),
                "document_id": str(row.document_id),
                "path": row.path,
                "title": row.title,
                "doc_type": row.doc_type,
                "version": row.version,
                "heading": row.heading,
                "excerpt": row.content[:500],
                "vec_similarity": 0.0,
                "fts_match": True,
                "score": 0.0,
            },
        )
        entry["fts_match"] = True
        entry["score"] += 1.15 / (rrf_k + rank)

    ranked = sorted(combined.values(), key=lambda x: x["score"], reverse=True)
    seen_docs: set[str] = set()
    results: list[dict] = []
    for item in ranked:
        if item["document_id"] in seen_docs:
            continue
        seen_docs.add(item["document_id"])
        item["score"] = round(item["score"], 6)
        item["vec_similarity"] = round(item["vec_similarity"], 4)
        results.append(item)
        if len(results) >= limit:
            break
    return results


async def _search_knowledge_sqlite(
    session: AsyncSession,
    project_id: uuid.UUID,
    clean_query: str,
    query_vec: list[float],
    doc_types: Sequence[str] | None,
    candidate_k: int,
    limit: int,
) -> list[dict]:
    stmt = (
        select(
            DocumentChunk.id,
            DocumentChunk.document_id,
            DocumentChunk.heading,
            DocumentChunk.content,
            DocumentChunk.tsv,
            DocumentChunk.embedding,
            Document.path,
            Document.title,
            Document.doc_type,
            Document.version,
        )
        .join(Document, Document.id == DocumentChunk.document_id)
        .where(DocumentChunk.project_id == project_id)
    )
    if doc_types:
        stmt = stmt.where(Document.doc_type.in_(list(doc_types)))
    rows = (await session.execute(stmt)).all()

    q_lower = clean_query.lower()
    q_tokens = list(dict.fromkeys(_SEARCH_TOKEN_RE.findall(q_lower)))

    vec_candidates: list[tuple[float, SimpleNamespace]] = []
    fts_candidates: list[tuple[float, SimpleNamespace]] = []

    for row in rows:
        vec = row.embedding or []
        sim = _cosine_similarity(vec, query_vec) if vec else 0.0
        ns = SimpleNamespace(
            id=row.id,
            document_id=row.document_id,
            heading=row.heading,
            content=row.content,
            path=row.path,
            title=row.title,
            doc_type=row.doc_type,
            version=row.version,
            vec_sim=sim,
        )
        vec_candidates.append((sim, ns))

        hay = (
            row.tsv
            if isinstance(row.tsv, str) and row.tsv
            else f"{row.title}\n{row.path}\n{row.heading}\n{row.content}"
        ).lower()
        fts_score = 0.0
        if q_lower in hay:
            fts_score += 5.0
        if q_lower in (row.title or "").lower() or q_lower in (row.path or "").lower():
            fts_score += 3.0
        for tok in q_tokens:
            if tok in hay:
                fts_score += 1.5 + min(hay.count(tok), 4) * 0.25
        if fts_score > 0.0:
            fts_candidates.append((fts_score, ns))

    vec_candidates.sort(key=lambda pair: pair[0], reverse=True)
    fts_candidates.sort(key=lambda pair: pair[0], reverse=True)
    vec_rows = [pair[1] for pair in vec_candidates[:candidate_k]]
    fts_rows = [pair[1] for pair in fts_candidates[:candidate_k]]
    return _fuse_rrf(vec_rows, fts_rows, limit)


async def search_knowledge(
    session: AsyncSession,
    project_id: uuid.UUID,
    query: str,
    *,
    doc_types: Sequence[str] | None = None,
    limit: int = 8,
) -> list[dict]:
    clean_query = query.strip()
    if not clean_query:
        return []
    limit = max(1, min(limit, 30))
    candidate_k = max(limit * 4, 24)

    provider = get_embedding_provider()
    query_vec = await provider.embed_query(clean_query)

    if _is_sqlite(session):
        return await _search_knowledge_sqlite(
            session, project_id, clean_query, query_vec, doc_types, candidate_k, limit
        )

    # 1. Vector similarity candidates (pgvector cosine distance)
    dist_expr = DocumentChunk.embedding.cosine_distance(query_vec)
    vec_stmt = (
        select(
            DocumentChunk.id,
            DocumentChunk.document_id,
            DocumentChunk.heading,
            DocumentChunk.content,
            Document.path,
            Document.title,
            Document.doc_type,
            Document.version,
            (1.0 - dist_expr).label("vec_sim"),
        )
        .join(Document, Document.id == DocumentChunk.document_id)
        .where(DocumentChunk.project_id == project_id)
    )
    if doc_types:
        vec_stmt = vec_stmt.where(Document.doc_type.in_(list(doc_types)))
    vec_stmt = vec_stmt.order_by(dist_expr.asc()).limit(candidate_k)
    vec_rows = (await session.execute(vec_stmt)).all()

    # 2. Full-text + exact identifier substring candidates
    tsq = func.plainto_tsquery("simple", clean_query)
    fts_rank_expr = func.ts_rank_cd(DocumentChunk.tsv, tsq)
    like_pat = f"%{clean_query}%"
    fts_stmt = (
        select(
            DocumentChunk.id,
            DocumentChunk.document_id,
            DocumentChunk.heading,
            DocumentChunk.content,
            Document.path,
            Document.title,
            Document.doc_type,
            Document.version,
            fts_rank_expr.label("fts_rank"),
        )
        .join(Document, Document.id == DocumentChunk.document_id)
        .where(
            DocumentChunk.project_id == project_id,
            or_(
                DocumentChunk.tsv.op("@@")(tsq),
                DocumentChunk.content.ilike(like_pat),
                Document.title.ilike(like_pat),
                Document.path.ilike(like_pat),
            ),
        )
    )
    if doc_types:
        fts_stmt = fts_stmt.where(Document.doc_type.in_(list(doc_types)))
    fts_stmt = fts_stmt.order_by(fts_rank_expr.desc()).limit(candidate_k)
    fts_rows = (await session.execute(fts_stmt)).all()

    return _fuse_rrf(vec_rows, fts_rows, limit)
