#!/usr/bin/env python3
"""Live E2E smoke test against running AgentHub server using official MCP Streamable HTTP client."""
from __future__ import annotations

import asyncio
import json
import sys
import uuid

import httpx
import httpx2
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

BASE_URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000"


def _parse_tool_json(result) -> object:
    assert not result.is_error, f"MCP tool returned error: {result.content}"
    if result.structured_content is not None:
        return result.structured_content
    text_parts = [c.text for c in result.content if getattr(c, "text", None)]
    raw = "\n".join(text_parts)
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return raw


async def main() -> None:
    suffix = uuid.uuid4().hex[:6]
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=15.0) as http:
        # 1. Verify /mcp rejects unauthenticated calls
        unauth = await http.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize"})
        assert unauth.status_code == 401, f"Expected 401 on unauth /mcp, got {unauth.status_code}"
        print("[OK] Unauthenticated /mcp rejected with 401")

        # 2. Setup or login
        setup_status = (await http.get("/api/auth/setup-status")).json()
        if setup_status["needs_setup"]:
            r = await http.post(
                "/api/auth/setup",
                json={"username": "admin", "display_name": "Admin", "password": "smoke-password-123"},
            )
            assert r.status_code == 201, r.text
            admin_jwt = r.json()["access_token"]
        else:
            r = await http.post(
                "/api/auth/login",
                json={"username": "admin", "password": "smoke-password-123"},
            )
            assert r.status_code == 200, f"Login failed: {r.text}"
            admin_jwt = r.json()["access_token"]

        admin_hdr = {"Authorization": f"Bearer {admin_jwt}"}
        proj_slug = f"smoke-{suffix}"
        r = await http.post(
            "/api/projects",
            headers=admin_hdr,
            json={"name": f"Smoke {suffix}", "slug": proj_slug, "vision_md": "E2E smoke project"},
        )
        assert r.status_code == 201, r.text

        # Create Orchestrator + Worker agents
        orch_res = (
            await http.post(
                "/api/agents",
                headers=admin_hdr,
                json={
                    "slug": f"orch-{suffix}",
                    "display_name": "Smoke Orchestrator",
                    "role": "orchestrator",
                    "runner_kind": "claude_code",
                    "project_slug": proj_slug,
                },
            )
        ).json()
        orch_pat = orch_res["issued_token"]

        worker_res = (
            await http.post(
                "/api/agents",
                headers=admin_hdr,
                json={
                    "slug": f"worker-{suffix}",
                    "display_name": "Smoke Worker",
                    "role": "worker",
                    "runner_kind": "opencode",
                    "project_slug": proj_slug,
                },
            )
        ).json()
        worker_pat = worker_res["issued_token"]

        # Create outsider project + user via invite on outsider project
        outsider_slug = f"other-{suffix}"
        await http.post(
            "/api/projects",
            headers=admin_hdr,
            json={"name": "Outsider Project", "slug": outsider_slug},
        )
        inv = (
            await http.post(
                f"/api/projects/{outsider_slug}/invites",
                headers=admin_hdr,
                json={"role": "admin", "max_uses": 1},
            )
        ).json()
        out_user = (
            await http.post(
                "/api/auth/register-with-invite",
                json={
                    "invite_code": inv["code"],
                    "username": f"outsider-{suffix}",
                    "display_name": "Outsider",
                    "password": "password123",
                },
            )
        ).json()
        out_pat = (
            await http.post(
                "/api/tokens",
                headers={"Authorization": f"Bearer {out_user['access_token']}"},
                json={"name": "outsider-pat", "scopes": ["read", "write"]},
            )
        ).json()["token"]

    # 3. Orchestrator MCP session
    async with httpx2.AsyncClient(
        headers={"Authorization": f"Bearer {orch_pat}"},
        timeout=120.0,
    ) as orch_http:
        async with streamable_http_client(f"{BASE_URL}/mcp", http_client=orch_http) as (r, w):
            async with ClientSession(r, w) as session:
                await session.initialize()
                tools_res = await session.list_tools()
                tool_names = {t.name for t in tools_res.tools}
                assert len(tool_names) == 22, f"Expected 22 tools, got {len(tool_names)}: {tool_names}"
                assert "wait_for_task" in tool_names
                print(f"[OK] MCP initialized with {len(tool_names)} tools")

                prompts_res = await session.list_prompts()
                prompt_names = {p.name for p in prompts_res.prompts}
                assert {"orchestrator_role", "worker_role", "reviewer_role"}.issubset(prompt_names)
                print(f"[OK] MCP prompts verified: {sorted(prompt_names)}")

                doc_res = await session.call_tool(
                    "upsert_document",
                    {
                        "project_slug": proj_slug,
                        "path": "specs/auth.md",
                        "title": "Auth Spec",
                        "doc_type": "spec",
                        "content_md": "# Auth\nUse JWT for UI and PAT ah_ tokens for MCP clients.",
                    },
                )
                doc_out = _parse_tool_json(doc_res)
                assert doc_out["version"] == 1

                t1_res = await session.call_tool(
                    "create_task",
                    {
                        "project_slug": proj_slug,
                        "title": "Implement auth middleware",
                        "linked_doc_paths": ["specs/auth.md"],
                        "acceptance_criteria_md": "401 on missing token",
                    },
                )
                t1 = _parse_tool_json(t1_res)
                t2_res = await session.call_tool(
                    "create_task",
                    {
                        "project_slug": proj_slug,
                        "title": "Build UI login screen",
                        "depends_on_task_ids": [t1["id"]],
                    },
                )
                t2 = _parse_tool_json(t2_res)
                assert t2["status"] == "blocked"

                disp = _parse_tool_json(
                    await session.call_tool(
                        "dispatch_task",
                        {
                            "project_slug": proj_slug,
                            "task_id": t1["id"],
                            "target_agent_slug": f"worker-{suffix}",
                            "instructions_md": "Implement Bearer PAT verification",
                        },
                    )
                )
                assert disp["task_id"] == t1["id"]

                # Test update_project, get_agent_brief, delete_task, and scoped create_project rejection
                upd_proj = _parse_tool_json(
                    await session.call_tool(
                        "update_project",
                        {
                            "project_slug": proj_slug,
                            "git_remote_url": "https://github.com/example/smoke-site.git",
                            "default_branch": "main",
                        },
                    )
                )
                assert upd_proj["git_remote_url"] == "https://github.com/example/smoke-site.git"

                brief = _parse_tool_json(
                    await session.call_tool("get_agent_brief", {"project_slug": proj_slug})
                )
                assert brief["project"]["slug"] == proj_slug
                assert len(brief["active_tasks"]) >= 2

                t3 = _parse_tool_json(
                    await session.call_tool(
                        "create_task", {"project_slug": proj_slug, "title": "Temp blocker"}
                    )
                )
                t4 = _parse_tool_json(
                    await session.call_tool(
                        "create_task",
                        {
                            "project_slug": proj_slug,
                            "title": "Blocked on temp",
                            "depends_on_task_ids": [t3["id"]],
                        },
                    )
                )
                assert t4["status"] == "blocked"
                del_t3 = _parse_tool_json(
                    await session.call_tool(
                        "delete_task", {"project_slug": proj_slug, "task_id": t3["id"]}
                    )
                )
                assert del_t3["deleted"] is True and t4["id"] in del_t3["unblocked_task_ids"]
                await session.call_tool("delete_task", {"project_slug": proj_slug, "task_id": t4["id"]})

                bad_create_proj = await session.call_tool(
                    "create_project", {"name": "Blocked Scoped", "slug": f"bad-{suffix}"}
                )
                assert bad_create_proj.is_error, "Project-scoped token must not create new projects"
                print(
                    f"[OK] Orchestrator verified 22 tools (brief/update_project/delete_task/scoped-guard) & dispatched #{t1['id']}"
                )

    # 4. Outsider isolation check over MCP
    async with httpx2.AsyncClient(
        headers={"Authorization": f"Bearer {out_pat}"},
        timeout=30.0,
    ) as out_http:
        async with streamable_http_client(f"{BASE_URL}/mcp", http_client=out_http) as (r, w):
            async with ClientSession(r, w) as session:
                await session.initialize()
                projs = _parse_tool_json(await session.call_tool("list_projects", {}))
                if isinstance(projs, dict) and "result" in projs:
                    projs = projs["result"]
                assert all(p["slug"] != proj_slug for p in projs)
                bad_read = await session.call_tool(
                    "read_document", {"project_slug": proj_slug, "path": "specs/auth.md"}
                )
                assert bad_read.is_error, "Outsider should not be able to read another project's doc"
                own_proj = _parse_tool_json(
                    await session.call_tool(
                        "create_project",
                        {"name": f"Out Site {suffix}", "slug": f"out-site-{suffix}"},
                    )
                )
                assert own_proj["slug"] == f"out-site-{suffix}"
                print("[OK] Outsider MCP isolation + global create_project verified")

    # 5. Worker MCP session: search, resource read, prompt, complete -> unblocks #t2
    async with httpx2.AsyncClient(
        headers={"Authorization": f"Bearer {worker_pat}"},
        timeout=30.0,
    ) as work_http:
        async with streamable_http_client(f"{BASE_URL}/mcp", http_client=work_http) as (r, w):
            async with ClientSession(r, w) as session:
                await session.initialize()
                hits = _parse_tool_json(
                    await session.call_tool(
                        "search_knowledge",
                        {"project_slug": proj_slug, "query": "Bearer PAT ah_ tokens"},
                    )
                )
                if isinstance(hits, dict) and "result" in hits:
                    hits = hits["result"]
                assert hits and hits[0]["path"] == "specs/auth.md"

                ctx = _parse_tool_json(
                    await session.call_tool(
                        "get_task_context", {"project_slug": proj_slug, "task_id": t1["id"]}
                    )
                )
                assert len(ctx["linked_documents"]) == 1

                res_read = await session.read_resource(f"agenthub://projects/{proj_slug}/docs/specs/auth.md")
                assert "PAT ah_ tokens" in res_read.contents[0].text

                prompt_get = await session.get_prompt(
                    "worker_role", {"project_slug": proj_slug, "task_id": str(t1["id"])}
                )
                assert prompt_get.messages

                done = _parse_tool_json(
                    await session.call_tool(
                        "complete_task_run",
                        {
                            "project_slug": proj_slug,
                            "task_id": t1["id"],
                            "summary_md": "Implemented middleware and tests",
                            "status": "done",
                        },
                    )
                )
                assert t2["id"] in done["unblocked_task_ids"]

                waited = _parse_tool_json(
                    await session.call_tool(
                        "wait_for_task",
                        {"project_slug": proj_slug, "timeout_seconds": 3},
                    )
                )
                assert waited["status"] == "task_ready"
                assert waited["claimed"] is True
                assert waited["task_context"]["task"]["id"] == t2["id"]

                done2 = _parse_tool_json(
                    await session.call_tool(
                        "complete_task_run",
                        {
                            "project_slug": proj_slug,
                            "task_id": t2["id"],
                            "summary_md": "Verified wait_for_task claim & done",
                            "status": "done",
                        },
                    )
                )
                assert done2["status"] == "done"

                idle = _parse_tool_json(
                    await session.call_tool(
                        "wait_for_task",
                        {"project_slug": proj_slug, "timeout_seconds": 1},
                    )
                )
                assert idle["status"] == "idle"
                assert idle["claimed"] is False
                print(
                    f"[OK] Worker searched knowledge, read resource/prompt, completed #{t1['id']}, auto-claimed #{t2['id']} via wait_for_task"
                )

    print("ALL E2E MCP SMOKE CHECKS PASSED")


if __name__ == "__main__":
    asyncio.run(main())
