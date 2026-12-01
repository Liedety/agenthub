from __future__ import annotations

import pytest


@pytest.mark.asyncio
async def test_documents_optimistic_lock_and_hybrid_search(client):
    r = await client.post(
        "/api/auth/setup",
        json={"username": "lead", "display_name": "Lead", "password": "password123"},
    )
    headers = {"Authorization": f"Bearer {r.json()['access_token']}"}

    await client.post(
        "/api/projects",
        headers=headers,
        json={"name": "Core", "slug": "core"},
    )

    # Create spec document v1
    r = await client.put(
        "/api/projects/core/documents/item",
        headers=headers,
        json={
            "path": "specs/auth.md",
            "title": "Authentication Specification",
            "doc_type": "spec",
            "content_md": "# Token Auth\nWe use `authenticate_pat` and Argon2 password hashing.\n\n## Русский раздел\nХраним токены только в виде SHA-256 хэшей.",
            "tags": ["security", "auth"],
        },
    )
    assert r.status_code == 200
    assert r.json()["version"] == 1
    assert r.json()["created"] is True

    # Stale update rejected with 409 Conflict
    r = await client.put(
        "/api/projects/core/documents/item",
        headers=headers,
        json={
            "path": "specs/auth.md",
            "title": "Authentication Specification",
            "doc_type": "spec",
            "content_md": "overwrite attempt",
            "expected_version": 99,
        },
    )
    assert r.status_code == 409

    # Valid update v1 -> v2
    r = await client.put(
        "/api/projects/core/documents/item",
        headers=headers,
        json={
            "path": "specs/auth.md",
            "title": "Authentication Specification",
            "doc_type": "spec",
            "content_md": "# Token Auth\nWe use `authenticate_pat` and Argon2 password hashing.\n\n## Русский раздел\nХраним токены только в виде SHA-256 хэшей и поддерживаем ревок.",
            "expected_version": 1,
            "change_summary": "Added revocation note",
        },
    )
    assert r.status_code == 200
    assert r.json()["version"] == 2

    # Revisions exist
    r = await client.get(
        "/api/projects/core/documents/revisions",
        headers=headers,
        params={"path": "specs/auth.md"},
    )
    assert r.status_code == 200
    assert [rev["version"] for rev in r.json()] == [2, 1]

    # Add second doc
    await client.put(
        "/api/projects/core/documents/item",
        headers=headers,
        json={
            "path": "notes/ui.md",
            "title": "UI Design",
            "doc_type": "note",
            "content_md": "# Monochrome UI\nStrict dark canvas #0C0D10 without glow.",
        },
    )

    # Search exact identifier
    r = await client.post(
        "/api/projects/core/search",
        headers=headers,
        json={"query": "authenticate_pat", "limit": 5},
    )
    assert r.status_code == 200
    results = r.json()["results"]
    assert len(results) >= 1
    assert results[0]["path"] == "specs/auth.md"

    # Search Russian term
    r = await client.post(
        "/api/projects/core/search",
        headers=headers,
        json={"query": "SHA-256 хэшей", "limit": 5},
    )
    assert r.status_code == 200
    assert r.json()["results"][0]["path"] == "specs/auth.md"
