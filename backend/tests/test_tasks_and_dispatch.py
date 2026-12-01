from __future__ import annotations

import asyncio
import pytest


@pytest.mark.asyncio
async def test_dag_concurrent_claim_dispatch_and_unblock(client):
    # Setup user & project
    r = await client.post(
        "/api/auth/setup",
        json={"username": "coord", "display_name": "Coordinator", "password": "password123"},
    )
    user_headers = {"Authorization": f"Bearer {r.json()['access_token']}"}
    await client.post(
        "/api/projects",
        headers=user_headers,
        json={"name": "Hub", "slug": "hub"},
    )

    # Register 2 worker agents with PAT tokens
    r1 = await client.post(
        "/api/agents",
        headers=user_headers,
        json={
            "slug": "worker-1",
            "display_name": "Worker 1",
            "role": "worker",
            "runner_kind": "opencode",
            "capabilities": ["python", "backend"],
        },
    )
    assert r1.status_code == 201
    w1_headers = {"Authorization": f"Bearer {r1.json()['issued_token']}"}

    r2 = await client.post(
        "/api/agents",
        headers=user_headers,
        json={
            "slug": "worker-2",
            "display_name": "Worker 2",
            "role": "worker",
            "runner_kind": "claude_code",
            "capabilities": ["python", "backend"],
        },
    )
    assert r2.status_code == 201
    w2_headers = {"Authorization": f"Bearer {r2.json()['issued_token']}"}

    # Create Task 1 (ready) and Task 2 (depends on Task 1 -> auto blocked)
    t1 = (
        await client.post(
            "/api/projects/hub/tasks",
            headers=user_headers,
            json={"title": "Build API core", "priority": "high", "status": "ready"},
        )
    ).json()
    t2 = (
        await client.post(
            "/api/projects/hub/tasks",
            headers=user_headers,
            json={
                "title": "Build UI on API",
                "priority": "medium",
                "status": "ready",
                "depends_on_task_ids": [t1["id"]],
            },
        )
    ).json()
    assert t2["status"] == "blocked"
    assert t2["is_unblocked"] is False

    # Cycle detection: making Task 1 depend on Task 2 must fail with 422
    r_cycle = await client.patch(
        f"/api/projects/hub/tasks/{t1['id']}",
        headers=user_headers,
        json={"depends_on_task_ids": [t2["id"]]},
    )
    assert r_cycle.status_code == 422

    # Concurrent claim: only one worker gets Task 1; the other gets claimed=False
    c1, c2 = await asyncio.gather(
        client.post("/api/projects/hub/tasks/claim", headers=w1_headers, json={"capabilities": ["python"]}),
        client.post("/api/projects/hub/tasks/claim", headers=w2_headers, json={"capabilities": ["python"]}),
    )
    claimed_flags = sorted([c1.json()["claimed"], c2.json()["claimed"]])
    assert claimed_flags == [False, True]

    # Complete Task 1 as done -> Task 2 automatically transitions to ready
    winner_headers = w1_headers if c1.json()["claimed"] else w2_headers
    r_done = await client.post(
        f"/api/projects/hub/tasks/{t1['id']}/complete",
        headers=winner_headers,
        json={"summary_md": "API implemented and tested", "status": "done"},
    )
    assert r_done.status_code == 200
    assert t2["id"] in r_done.json()["unblocked_task_ids"]

    t2_ctx = (await client.get(f"/api/projects/hub/tasks/{t2['id']}/context", headers=user_headers)).json()
    assert t2_ctx["task"]["status"] == "ready"
    assert t2_ctx["task"]["is_unblocked"] is True

    # Dispatch Task 2 -> Reject -> Re-dispatch -> Approve -> Complete
    disp1 = await client.post(
        f"/api/projects/hub/tasks/{t2['id']}/dispatch",
        headers=user_headers,
        json={"target_agent_slug": "worker-2", "instructions_md": "Use strict dark monochrome UI"},
    )
    assert disp1.status_code == 200
    run_id_1 = disp1.json()["run_id"]

    # Appears in pending approvals
    pending = (await client.get("/api/tasks/pending-approvals", headers=user_headers)).json()
    assert len(pending) == 1 and pending[0]["run_id"] == run_id_1

    # Reject
    rej = await client.post(
        f"/api/projects/hub/runs/{run_id_1}/reject",
        headers=user_headers,
        json={"reason": "Busy on hotfix"},
    )
    assert rej.status_code == 200
    assert rej.json()["approval_status"] == "rejected"

    # Re-dispatch and approve
    disp2 = (
        await client.post(
            f"/api/projects/hub/tasks/{t2['id']}/dispatch",
            headers=user_headers,
            json={"target_agent_slug": "worker-1"},
        )
    ).json()
    app_res = await client.post(
        f"/api/projects/hub/runs/{disp2['run_id']}/approve",
        headers=user_headers,
        json={"mode": "approved"},
    )
    assert app_res.status_code == 200
    assert app_res.json()["status"] == "running"
