from __future__ import annotations

import uuid

import pytest

from app.auth.deps import Principal, current_mcp_principal
from app.mcp_server import tools as mcp_tools
from app.services.errors import ForbiddenError


@pytest.mark.asyncio
async def test_antigravity_runner_rotate_token_and_task_delete(client):
    # 1. Setup admin & member
    r = await client.post(
        "/api/auth/setup",
        json={"username": "lead", "display_name": "Lead", "password": "password123"},
    )
    assert r.status_code == 201
    lead_headers = {"Authorization": f"Bearer {r.json()['access_token']}"}

    proj = (
        await client.post(
            "/api/projects",
            headers=lead_headers,
            json={"name": "UX Test", "slug": "ux-test"},
        )
    ).json()

    inv = (
        await client.post(
            f"/api/projects/{proj['slug']}/invites",
            headers=lead_headers,
            json={"role": "member", "max_uses": 1},
        )
    ).json()
    mem = (
        await client.post(
            "/api/auth/register-with-invite",
            json={
                "invite_code": inv["code"],
                "username": "dev1",
                "display_name": "Dev 1",
                "password": "password123",
            },
        )
    ).json()
    mem_headers = {"Authorization": f"Bearer {mem['access_token']}"}

    # 2. Register agent with antigravity runner_kind
    ag_res = await client.post(
        "/api/agents",
        headers=lead_headers,
        json={
            "slug": "ag-main",
            "display_name": "Antigravity Main",
            "role": "orchestrator",
            "runner_kind": "antigravity",
            "project_slug": proj["slug"],
        },
    )
    assert ag_res.status_code == 201
    ag = ag_res.json()
    assert ag["runner_kind"] == "antigravity"
    old_tok = ag["issued_token"]

    # Non-owner member cannot rotate lead's agent token
    bad_rot = await client.post(
        f"/api/agents/{ag['id']}/rotate-token",
        headers=mem_headers,
        json={"revoke_previous": True},
    )
    assert bad_rot.status_code == 403

    # Owner rotates token with revoke_previous=True
    rot = await client.post(
        f"/api/agents/{ag['id']}/rotate-token",
        headers=lead_headers,
        json={"revoke_previous": True},
    )
    assert rot.status_code == 201
    rot_data = rot.json()
    assert rot_data["revoked_count"] == 1
    new_tok = rot_data["token"]
    assert new_tok != old_tok

    # Old token returns 401, new token returns 200
    old_check = await client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {old_tok}"}
    )
    assert old_check.status_code == 401
    new_check = await client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {new_tok}"}
    )
    assert new_check.status_code == 200

    # 3. Task creation + dependency + dispatch + DELETE unblocks dependent
    t1 = (
        await client.post(
            f"/api/projects/{proj['slug']}/tasks",
            headers=lead_headers,
            json={"title": "Blocker task", "status": "ready"},
        )
    ).json()
    t2 = (
        await client.post(
            f"/api/projects/{proj['slug']}/tasks",
            headers=lead_headers,
            json={
                "title": "Dependent task",
                "status": "ready",
                "depends_on_task_ids": [t1["id"]],
            },
        )
    ).json()
    assert t2["status"] == "blocked"

    # Dispatch t1 so TaskRun row exists prior to deletion
    disp = await client.post(
        f"/api/projects/{proj['slug']}/tasks/{t1['id']}/dispatch",
        headers=lead_headers,
        json={"target_agent_slug": "ag-main", "instructions_md": "Run check"},
    )
    assert disp.status_code == 200

    del_res = await client.delete(
        f"/api/projects/{proj['slug']}/tasks/{t1['id']}",
        headers=lead_headers,
    )
    assert del_res.status_code == 200
    assert del_res.json()["deleted"] is True
    assert t2["id"] in del_res.json()["unblocked_task_ids"]

    t1_after = await client.get(
        f"/api/projects/{proj['slug']}/tasks/{t1['id']}/context",
        headers=lead_headers,
    )
    assert t1_after.status_code == 404

    t2_after = (
        await client.get(
            f"/api/projects/{proj['slug']}/tasks/{t2['id']}/context",
            headers=lead_headers,
        )
    ).json()
    assert t2_after["task"]["status"] == "ready"
    assert t2_after["task"]["depends_on"] == []


@pytest.mark.asyncio
async def test_mcp_brief_project_tools_and_rbac(client):
    r = await client.post(
        "/api/auth/setup",
        json={"username": "boss", "display_name": "Boss", "password": "password123"},
    )
    boss_user = r.json()["user"]
    boss_headers = {"Authorization": f"Bearer {r.json()['access_token']}"}

    proj = (
        await client.post(
            "/api/projects",
            headers=boss_headers,
            json={"name": "Brief Project", "slug": "brief-proj", "vision_md": "Initial"},
        )
    ).json()

    inv = (
        await client.post(
            f"/api/projects/{proj['slug']}/invites",
            headers=boss_headers,
            json={"role": "member", "max_uses": 1},
        )
    ).json()
    worker_reg = (
        await client.post(
            "/api/auth/register-with-invite",
            json={
                "invite_code": inv["code"],
                "username": "worker_u",
                "display_name": "Worker User",
                "password": "password123",
            },
        )
    ).json()
    worker_user = worker_reg["user"]
    worker_headers = {"Authorization": f"Bearer {worker_reg['access_token']}"}

    # Global agent for boss & scoped agent for worker
    boss_ag = (
        await client.post(
            "/api/agents",
            headers=boss_headers,
            json={
                "slug": "boss-ag",
                "display_name": "Boss Agent",
                "role": "orchestrator",
                "runner_kind": "antigravity",
            },
        )
    ).json()
    worker_ag = (
        await client.post(
            "/api/agents",
            headers=worker_headers,
            json={
                "slug": "work-ag",
                "display_name": "Worker Agent",
                "role": "worker",
                "runner_kind": "antigravity",
                "project_slug": proj["slug"],
            },
        )
    ).json()

    # Create 2 tasks + 1 doc + 1 message
    t_assigned = (
        await client.post(
            f"/api/projects/{proj['slug']}/tasks",
            headers=boss_headers,
            json={
                "title": "Build landing page",
                "status": "ready",
                "assigned_agent_slug": "work-ag",
            },
        )
    ).json()
    t_done = (
        await client.post(
            f"/api/projects/{proj['slug']}/tasks",
            headers=boss_headers,
            json={"title": "Already finished", "status": "done"},
        )
    ).json()
    await client.post(
        f"/api/projects/{proj['slug']}/messages",
        headers=boss_headers,
        json={"body_md": "Start on landing page", "to_agent_slug": "work-ag"},
    )

    boss_principal = Principal(
        user_id=uuid.UUID(boss_user["id"]),
        username=boss_user["username"],
        display_name=boss_user["display_name"],
        is_admin=True,
        scopes=frozenset({"read", "write", "orchestrate", "runner"}),
        auth_type="pat",
        agent_id=uuid.UUID(boss_ag["id"]),
        agent_slug=boss_ag["slug"],
        token_project_id=None,
    )
    worker_scoped_principal = Principal(
        user_id=uuid.UUID(worker_user["id"]),
        username=worker_user["username"],
        display_name=worker_user["display_name"],
        is_admin=False,
        scopes=frozenset({"read", "write", "orchestrate", "runner"}),
        auth_type="pat",
        agent_id=uuid.UUID(worker_ag["id"]),
        agent_slug=worker_ag["slug"],
        token_project_id=uuid.UUID(proj["id"]),
    )

    # Global token can create_project and update_project (admin fields)
    tok = current_mcp_principal.set(boss_principal)
    try:
        created_proj = await mcp_tools.create_project(
            name="Agent Created Site",
            slug="agent-site",
            git_remote_url="https://github.com/example/agent-site.git",
        )
        assert created_proj["slug"] == "agent-site"

        updated_proj = await mcp_tools.update_project(
            project_slug="brief-proj",
            git_remote_url="https://github.com/example/brief.git",
            default_branch="develop",
        )
        assert updated_proj["git_remote_url"] == "https://github.com/example/brief.git"
        assert updated_proj["default_branch"] == "develop"
    finally:
        current_mcp_principal.reset(tok)

    # Scoped worker token gets get_agent_brief, cannot create_project, can edit vision but NOT git_remote_url
    tok = current_mcp_principal.set(worker_scoped_principal)
    try:
        brief = await mcp_tools.get_agent_brief("brief-proj")
        assert brief["project"]["git_remote_url"] == "https://github.com/example/brief.git"
        assert [x["id"] for x in brief["my_tasks"]] == [t_assigned["id"]]
        assert all(x["id"] != t_done["id"] for x in brief["active_tasks"])
        assert len(brief["unread_messages"]) == 1

        with pytest.raises(ForbiddenError):
            await mcp_tools.create_project(name="Blocked Project", slug="blocked-proj")

        with pytest.raises(ForbiddenError):
            await mcp_tools.update_project(
                project_slug="brief-proj", git_remote_url="https://github.com/bad/hijack.git"
            )

        vision_edit = await mcp_tools.update_project(
            project_slug="brief-proj", vision_md="Updated by worker member"
        )
        assert vision_edit["vision_md"] == "Updated by worker member"

        del_out = await mcp_tools.delete_task("brief-proj", t_done["id"])
        assert del_out["deleted"] is True
    finally:
        current_mcp_principal.reset(tok)
