from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import JSON, BigInteger, DateTime, Float, Integer, String, Text
from sqlalchemy.dialects.postgresql import ARRAY, TSVECTOR, UUID as PG_UUID
from sqlalchemy.types import TypeDecorator

# SQLite requires INTEGER PRIMARY KEY (not BIGINT) for autoincrement rowid behavior
BigIntPK = BigInteger().with_variant(Integer, "sqlite")


class UTCDateTime(TypeDecorator):
    """Timezone-aware UTC DateTime that works cleanly on both PostgreSQL and SQLite."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Any) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            utc_val = value.replace(tzinfo=timezone.utc)
        else:
            utc_val = value.astimezone(timezone.utc)
        if dialect.name == "sqlite":
            return utc_val.replace(tzinfo=None)
        return utc_val

    def process_result_value(self, value: datetime | str | None, dialect: Any) -> datetime | None:
        if value is None:
            return None
        if isinstance(value, str):
            value = datetime.fromisoformat(value)
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)


class StringListType(TypeDecorator):
    """ARRAY(String) on PostgreSQL, JSON list[str] on SQLite."""

    impl = JSON
    cache_ok = True

    def load_dialect_impl(self, dialect: Any) -> Any:
        if dialect.name == "postgresql":
            return dialect.type_descriptor(ARRAY(String))
        return dialect.type_descriptor(JSON())

    def process_bind_param(self, value: Any, dialect: Any) -> list[str]:
        if value is None:
            return []
        return [str(x) for x in value]

    def process_result_value(self, value: Any, dialect: Any) -> list[str]:
        if value is None:
            return []
        return [str(x) for x in value]


class UuidListType(TypeDecorator):
    """ARRAY(UUID) on PostgreSQL, JSON list of UUID strings on SQLite."""

    impl = JSON
    cache_ok = True

    def load_dialect_impl(self, dialect: Any) -> Any:
        if dialect.name == "postgresql":
            return dialect.type_descriptor(ARRAY(PG_UUID(as_uuid=True)))
        return dialect.type_descriptor(JSON())

    def process_bind_param(self, value: Any, dialect: Any) -> list[Any]:
        if value is None:
            return []
        if dialect.name == "postgresql":
            return [x if isinstance(x, uuid.UUID) else uuid.UUID(str(x)) for x in value]
        return [str(x) for x in value]

    def process_result_value(self, value: Any, dialect: Any) -> list[uuid.UUID]:
        if value is None:
            return []
        return [x if isinstance(x, uuid.UUID) else uuid.UUID(str(x)) for x in value]


class SearchTextType(TypeDecorator):
    """TSVECTOR on PostgreSQL, lowercase Text on SQLite."""

    impl = Text
    cache_ok = True

    def load_dialect_impl(self, dialect: Any) -> Any:
        if dialect.name == "postgresql":
            return dialect.type_descriptor(TSVECTOR())
        return dialect.type_descriptor(Text())


class EmbeddingType(TypeDecorator):
    """Lazy pgvector Vector(384) on PostgreSQL, JSON float array on SQLite."""

    impl = JSON
    cache_ok = True

    class comparator_factory(TypeDecorator.Comparator):
        def cosine_distance(self, other: object) -> Any:
            return self.op("<=>", return_type=Float)(other)

    def load_dialect_impl(self, dialect: Any) -> Any:
        if dialect.name == "postgresql":
            from pgvector.sqlalchemy import Vector

            return dialect.type_descriptor(Vector(384))
        return dialect.type_descriptor(JSON())

    def process_bind_param(self, value: Any, dialect: Any) -> Any:
        if value is None:
            return None
        if dialect.name == "postgresql":
            return value
        return [round(float(x), 6) for x in value]

    def process_result_value(self, value: Any, dialect: Any) -> list[float] | None:
        if value is None:
            return None
        if hasattr(value, "tolist"):
            return [float(x) for x in value.tolist()]
        return [float(x) for x in value]
