from __future__ import annotations

import secrets
from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    database_url: str = Field(
        default="postgresql+asyncpg://agenthub:agenthub@127.0.0.1:5432/agenthub"
    )
    jwt_secret: str = Field(default="")
    jwt_algorithm: str = Field(default="HS256")
    jwt_expire_minutes: int = Field(default=60 * 24 * 7)

    hub_host: str = Field(default="0.0.0.0")
    hub_port: int = Field(default=8000)

    embedding_provider: str = Field(default="fastembed")  # fastembed | hash | openai
    embedding_model: str = Field(default="sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2")
    embedding_dim: int = Field(default=384)
    fastembed_cache_dir: str = Field(default=".fastembed_cache")
    openai_embedding_base_url: str = Field(default="")
    openai_embedding_api_key: str = Field(default="")

    frontend_dist_dir: str = Field(default="../frontend/dist")

    def resolved_jwt_secret(self) -> str:
        if self.jwt_secret and self.jwt_secret not in {
            "change_me_to_random_64_char_hex_string",
            "dev-insecure-change-in-production",
        }:
            return self.jwt_secret
        if not self.jwt_secret:
            # Ephemeral fallback for local dev/testing when .env is absent
            object.__setattr__(self, "jwt_secret", secrets.token_hex(32))
        return self.jwt_secret

    def resolved_frontend_dist(self) -> Path | None:
        p = Path(self.frontend_dist_dir)
        if not p.is_absolute():
            p = Path(__file__).resolve().parent.parent.joinpath(p).resolve()
        if p.is_dir() and (p / "index.html").is_file():
            return p
        return None


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
