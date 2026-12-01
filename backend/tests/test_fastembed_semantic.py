from __future__ import annotations

import os

import pytest

from app.config import get_settings
from app.services.embeddings import reset_embedding_provider


@pytest.mark.asyncio
async def test_real_fastembed_multilingual_semantic_search(client, tmp_path, monkeypatch):
    # Override to use real FastEmbed multilingual-e5-small model
    monkeypatch.setenv("EMBEDDING_PROVIDER", "fastembed")
    monkeypatch.setenv("FASTEMBED_CACHE_DIR", str(tmp_path / "fastembed_cache"))
    get_settings.cache_clear()
    reset_embedding_provider()

    try:
        r = await client.post(
            "/api/auth/setup",
            json={"username": "ml", "display_name": "ML", "password": "password123"},
        )
        headers = {"Authorization": f"Bearer {r.json()['access_token']}"}
        await client.post("/api/projects", headers=headers, json={"name": "Sem", "slug": "sem"})

        await client.put(
            "/api/projects/sem/documents/item",
            headers=headers,
            json={
                "path": "adr/auth-design.md",
                "title": "Security Model",
                "doc_type": "adr",
                "content_md": "Для входа участников используем JWT, а ИИ-клиенты получают персональные ключи доступа с SHA-256 хэшированием.",
            },
        )
        await client.put(
            "/api/projects/sem/documents/item",
            headers=headers,
            json={
                "path": "notes/desktop-build.md",
                "title": "Packaging",
                "doc_type": "note",
                "content_md": "Сборка настольного клиента выполняется в GitHub Actions для Windows MSI и Arch Linux AppImage.",
            },
        )

        # Semantic query with zero exact keyword overlap to the auth ADR
        res = await client.post(
            "/api/projects/sem/search",
            headers=headers,
            json={"query": "как устроена авторизация и проверка паролей", "limit": 2},
        )
        assert res.status_code == 200
        hits = res.json()["results"]
        assert len(hits) == 2
        assert hits[0]["path"] == "adr/auth-design.md"
    finally:
        monkeypatch.setenv("EMBEDDING_PROVIDER", "hash")
        get_settings.cache_clear()
        reset_embedding_provider()
