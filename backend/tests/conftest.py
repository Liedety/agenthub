from __future__ import annotations

import os

os.environ.setdefault("EMBEDDING_PROVIDER", "hash")
os.environ.setdefault("JWT_SECRET", "test-secret-key-for-agenthub-pytest-suite-12345")

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.config import get_settings
from app.db.session import dispose_engine, get_engine
from app.main import app
from app.services.embeddings import reset_embedding_provider


@pytest_asyncio.fixture(autouse=True)
async def reset_db():
    get_settings.cache_clear()
    reset_embedding_provider()
    await dispose_engine()
    engine = get_engine()
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "TRUNCATE TABLE "
                "messages, task_runs, task_dependencies, tasks, "
                "document_chunks, document_revisions, documents, "
                "api_tokens, agents, project_invites, project_members, "
                "projects, users "
                "RESTART IDENTITY CASCADE"
            )
        )
    yield
    await dispose_engine()


@pytest_asyncio.fixture
async def client() -> AsyncClient:
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as ac:
        yield ac
