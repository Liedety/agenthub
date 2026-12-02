from __future__ import annotations

import os

os.environ.setdefault("EMBEDDING_PROVIDER", "hash")
os.environ.setdefault("JWT_SECRET", "test-secret-key-for-agenthub-pytest-suite-12345")

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.config import get_settings
from app.db.session import dispose_engine, get_engine, init_db_if_sqlite
from app.main import app
from app.services.embeddings import reset_embedding_provider

_TABLES_DELETE_ORDER = (
    "messages",
    "task_runs",
    "task_dependencies",
    "tasks",
    "document_chunks",
    "document_revisions",
    "documents",
    "api_tokens",
    "agents",
    "project_invites",
    "project_members",
    "projects",
    "users",
)


@pytest_asyncio.fixture(autouse=True)
async def reset_db():
    get_settings.cache_clear()
    reset_embedding_provider()
    await dispose_engine()
    engine = get_engine()
    if engine.dialect.name == "sqlite":
        await init_db_if_sqlite()
        async with engine.begin() as conn:
            for tbl in _TABLES_DELETE_ORDER:
                await conn.execute(text(f"DELETE FROM {tbl}"))
    else:
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    "TRUNCATE TABLE "
                    + ", ".join(_TABLES_DELETE_ORDER)
                    + " RESTART IDENTITY CASCADE"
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
