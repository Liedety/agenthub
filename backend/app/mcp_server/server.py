from __future__ import annotations

import json

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.resources import ResourceSecurity
from mcp.server.transport_security import TransportSecuritySettings
from starlette.types import Receive, Scope, Send

from app.auth.deps import Principal, current_mcp_principal, resolve_bearer_principal
from app.db.session import get_session_factory

mcp = MCPServer(
    name="AgentHub",
    instructions=(
        "AgentHub is the shared project brain and task orchestrator. "
        "Start by calling get_agent_brief(project_slug) for fast 1-call context loading "
        "(or list_projects if unknown). In autonomous watch mode, call wait_for_task(project_slug) "
        "to automatically pick up dispatched/ready tasks as soon as they appear, read full context "
        "via get_task_context before coding, and report completion via complete_task_run."
    ),
    resource_security=ResourceSecurity(
        reject_path_traversal=True,
        reject_absolute_paths=False,
    ),
)


def get_mcp_principal() -> Principal:
    principal = current_mcp_principal.get()
    if principal is None:
        raise PermissionError("Unauthenticated MCP request")
    return principal


class MCPAuthASGIApp:
    """ASGI endpoint that enforces Bearer authentication and sets ContextVar principal."""

    def __init__(self, mcp_server: MCPServer) -> None:
        # Initialize streamable_http_app once so session_manager is created.
        mcp_server.streamable_http_app(
            streamable_http_path="/",
            json_response=True,
            stateless_http=True,
            transport_security=TransportSecuritySettings(
                enable_dns_rebinding_protection=False
            ),
        )
        self._mcp_server = mcp_server

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return

        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
        auth_header = headers.get("authorization")

        factory = get_session_factory()
        async with factory() as session:
            principal = await resolve_bearer_principal(session, auth_header)

        if principal is None:
            body = json.dumps({"error": "Authentication required (Bearer ah_... PAT)"}).encode("utf-8")
            await send(
                {
                    "type": "http.response.start",
                    "status": 401,
                    "headers": [
                        (b"content-type", b"application/json"),
                        (b"www-authenticate", b"Bearer"),
                        (b"content-length", str(len(body)).encode("ascii")),
                    ],
                }
            )
            await send({"type": "http.response.body", "body": body})
            return

        token = current_mcp_principal.set(principal)
        try:
            await self._mcp_server.session_manager.handle_request(scope, receive, send)
        finally:
            current_mcp_principal.reset(token)
