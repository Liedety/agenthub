from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.routing import Route

# Register MCP tools, resources, and prompts before creating ASGI app
import app.mcp_server.prompts  # noqa: F401
import app.mcp_server.resources  # noqa: F401
import app.mcp_server.tools  # noqa: F401
from app.api import agents, auth, documents, messages, projects, system, tasks, ws
from app.config import get_settings
from app.db.session import dispose_engine, init_db_if_sqlite
from app.mcp_server.server import MCPAuthASGIApp, mcp
from app.services.errors import AppError

mcp_asgi_app = MCPAuthASGIApp(mcp)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await init_db_if_sqlite()
    async with mcp.session_manager.run():
        yield
    await dispose_engine()


def create_app() -> FastAPI:
    app = FastAPI(
        title="AgentHub",
        version="0.2.1",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.exception_handler(AppError)
    async def handle_app_error(_request: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.message, **({"meta": exc.detail} if exc.detail else {})},
        )

    app.include_router(system.router)
    app.include_router(auth.router)
    app.include_router(projects.router)
    app.include_router(documents.router)
    app.include_router(agents.router)
    app.include_router(tasks.router)
    app.include_router(messages.router)
    app.include_router(ws.router)

    # Mount MCP Streamable HTTP on both /mcp and /mcp/ without 307 redirects
    for mcp_path in ("/mcp", "/mcp/"):
        app.router.routes.append(
            Route(
                mcp_path,
                endpoint=mcp_asgi_app,
                methods=["GET", "POST", "DELETE"],
                include_in_schema=False,
            )
        )

    # Serve built frontend SPA when present
    dist_dir = get_settings().resolved_frontend_dist()
    if dist_dir is not None:
        assets_dir = dist_dir / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="spa-assets")

        index_file = dist_dir / "index.html"

        @app.get("/{full_path:path}", include_in_schema=False)
        async def spa_fallback(full_path: str):
            if full_path.startswith(("api/", "ws/", "mcp")):
                return JSONResponse(status_code=404, content={"detail": "Not found"})
            candidate = (dist_dir / full_path).resolve()
            if full_path and candidate.is_file() and candidate.is_relative_to(dist_dir):
                return FileResponse(candidate)
            return FileResponse(index_file)

    return app


app = create_app()
