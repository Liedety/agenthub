from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal, get_current_principal
from app.config import get_settings
from app.db.session import get_db
from app.services.network import detect_network_addresses

router = APIRouter(prefix="/api", tags=["system"])


@router.get("/health")
async def health_check(session: AsyncSession = Depends(get_db)) -> dict:
    await session.execute(text("SELECT 1"))
    settings = get_settings()
    return {
        "status": "ok",
        "version": "0.2.1",
        "db_dialect": session.get_bind().dialect.name,
        "embedding_provider": settings.embedding_provider,
        "embedding_model": settings.embedding_model,
    }


@router.get("/system/network-info")
async def network_info(
    _principal: Principal = Depends(get_current_principal),
) -> dict:
    settings = get_settings()
    return detect_network_addresses(port=settings.hub_port)
