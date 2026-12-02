from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

from sqlalchemy import event
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.config import get_settings

_engine: AsyncEngine | None = None
_session_factory: async_sessionmaker[AsyncSession] | None = None
_PG_ONLY_INDEX_NAMES = frozenset(
    {"ix_document_chunks_tsv", "ix_document_chunks_embedding_hnsw"}
)


def is_sqlite_url(url: str) -> bool:
    return url.strip().lower().startswith("sqlite")


def _ensure_sqlite_parent_dir(database_url: str) -> None:
    if ":memory:" in database_url:
        return
    # sqlite+aiosqlite:///relative/or/abs.db -> take part after sqlite+...:///
    if ":///" in database_url:
        raw_path = database_url.split(":///", 1)[1].split("?", 1)[0]
        if raw_path and raw_path != ":memory:":
            Path(raw_path).expanduser().resolve().parent.mkdir(parents=True, exist_ok=True)


def get_engine() -> AsyncEngine:
    global _engine
    if _engine is None:
        settings = get_settings()
        if is_sqlite_url(settings.database_url):
            _ensure_sqlite_parent_dir(settings.database_url)
            _engine = create_async_engine(
                settings.database_url,
                connect_args={"timeout": 30},
            )

            @event.listens_for(_engine.sync_engine, "connect")
            def _set_sqlite_pragmas(dbapi_conn, _conn_record) -> None:
                cursor = dbapi_conn.cursor()
                cursor.execute("PRAGMA foreign_keys=ON")
                cursor.execute("PRAGMA journal_mode=WAL")
                cursor.execute("PRAGMA synchronous=NORMAL")
                cursor.execute("PRAGMA busy_timeout=10000")
                cursor.close()
        else:
            _engine = create_async_engine(
                settings.database_url,
                pool_pre_ping=True,
                pool_size=10,
                max_overflow=20,
            )
    return _engine


def _create_sqlite_schema(sync_conn: Connection) -> None:
    from app.db.models import Base, DocumentChunk

    table = DocumentChunk.__table__
    stashed = [idx for idx in list(table.indexes) if idx.name in _PG_ONLY_INDEX_NAMES]
    for idx in stashed:
        table.indexes.discard(idx)
    try:
        Base.metadata.create_all(sync_conn, checkfirst=True)
    finally:
        for idx in stashed:
            table.indexes.add(idx)


async def init_db_if_sqlite() -> None:
    engine = get_engine()
    if engine.dialect.name != "sqlite":
        return
    async with engine.begin() as conn:
        await conn.run_sync(_create_sqlite_schema)


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    global _session_factory
    if _session_factory is None:
        _session_factory = async_sessionmaker(
            bind=get_engine(),
            class_=AsyncSession,
            expire_on_commit=False,
        )
    return _session_factory


async def dispose_engine() -> None:
    global _engine, _session_factory
    if _engine is not None:
        await _engine.dispose()
        _engine = None
        _session_factory = None


async def get_db() -> AsyncIterator[AsyncSession]:
    factory = get_session_factory()
    async with factory() as session:
        yield session
