from __future__ import annotations

import pytest


@pytest.mark.asyncio
async def test_setup_invite_rbac_and_revocation(client):
    # 1. Setup required initially
    r = await client.get("/api/auth/setup-status")
    assert r.status_code == 200
    assert r.json()["needs_setup"] is True

    # 2. First user setup succeeds
    r = await client.post(
        "/api/auth/setup",
        json={"username": "alice", "display_name": "Alice", "password": "password123"},
    )
    assert r.status_code == 201
    alice_jwt = r.json()["access_token"]
    alice_headers = {"Authorization": f"Bearer {alice_jwt}"}

    # Second setup attempt is blocked (closed registration)
    r = await client.post(
        "/api/auth/setup",
        json={"username": "hacker", "display_name": "Hacker", "password": "password123"},
    )
    assert r.status_code == 403

    # 3. Alice creates two projects: alpha and secret-beta
    r = await client.post(
        "/api/projects",
        headers=alice_headers,
        json={"name": "Alpha", "slug": "alpha", "vision_md": "Alpha project"},
    )
    assert r.status_code == 201
    r = await client.post(
        "/api/projects",
        headers=alice_headers,
        json={"name": "Secret Beta", "slug": "secret-beta"},
    )
    assert r.status_code == 201

    # 4. Alice creates an invite strictly for project 'alpha' with role 'member'
    r = await client.post(
        "/api/projects/alpha/invites",
        headers=alice_headers,
        json={"role": "member", "max_uses": 1, "expires_in_hours": 24},
    )
    assert r.status_code == 201
    invite_code = r.json()["code"]

    # Preview works without auth
    r = await client.get(f"/api/invites/{invite_code}/preview")
    assert r.status_code == 200
    assert r.json()["project_slug"] == "alpha"

    # 5. Bob registers with invite
    r = await client.post(
        "/api/auth/register-with-invite",
        json={
            "invite_code": invite_code,
            "username": "bob",
            "display_name": "Bob",
            "password": "password456",
        },
    )
    assert r.status_code == 201
    bob_jwt = r.json()["access_token"]
    bob_id = r.json()["user"]["id"]
    bob_headers = {"Authorization": f"Bearer {bob_jwt}"}

    # Invite max_uses=1 exhausted
    r = await client.get(f"/api/invites/{invite_code}/preview")
    assert r.status_code == 403

    # 6. Bob sees ONLY 'alpha', NOT 'secret-beta'
    r = await client.get("/api/projects", headers=bob_headers)
    assert r.status_code == 200
    slugs = [p["slug"] for p in r.json()]
    assert slugs == ["alpha"]

    r = await client.get("/api/projects/secret-beta/overview", headers=bob_headers)
    assert r.status_code == 403

    # 7. Bob creates a project-scoped PAT for alpha
    r = await client.post(
        "/api/tokens",
        headers=bob_headers,
        json={"name": "bob-alpha-pat", "project_slug": "alpha", "scopes": ["read", "write"]},
    )
    assert r.status_code == 201
    bob_pat_headers = {"Authorization": f"Bearer {r.json()['token']}"}

    r = await client.get("/api/projects/alpha/overview", headers=bob_pat_headers)
    assert r.status_code == 200

    # 8. Alice removes Bob from alpha -> Bob & his scoped PAT are immediately blocked
    r = await client.delete(f"/api/projects/alpha/members/{bob_id}", headers=alice_headers)
    assert r.status_code == 200

    r = await client.get("/api/projects/alpha/overview", headers=bob_headers)
    assert r.status_code == 403

    r = await client.get("/api/projects/alpha/overview", headers=bob_pat_headers)
    assert r.status_code == 401 or r.status_code == 403
