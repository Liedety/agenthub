#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [ ! -f .env ]; then
  cp .env.example .env
  RAND_JWT="$(openssl rand -hex 32 2>/dev/null || python3 -c 'import secrets; print(secrets.token_hex(32))')"
  sed -i "s|JWT_SECRET=.*|JWT_SECRET=${RAND_JWT}|" .env
  echo "[AgentHub] Created .env from .env.example with random JWT_SECRET"
fi

set -a
# shellcheck source=/dev/null
source .env
set +a

echo "[AgentHub] Starting PostgreSQL (pgvector)..."
docker compose up -d db

echo "[AgentHub] Waiting for PostgreSQL healthcheck..."
for _ in $(seq 1 30); do
  if docker compose exec -T db pg_isready -U "${POSTGRES_USER:-agenthub}" -d "${POSTGRES_DB:-agenthub}" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if [ ! -f frontend/dist/index.html ]; then
  echo "[AgentHub] Building frontend SPA..."
  (cd frontend && npm ci && npm run build)
fi

echo "[AgentHub] Syncing backend dependencies and running migrations..."
(cd backend && uv sync --python 3.12 && uv run alembic upgrade head)

HUB_PORT="${HUB_PORT:-8000}"
echo ""
echo "=========================================="
echo "AgentHub listening on port ${HUB_PORT}"
echo "Local:     http://127.0.0.1:${HUB_PORT}"
if command -v tailscale >/dev/null 2>&1; then
  TS_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
  if [ -n "$TS_IP" ]; then
    echo "Tailscale: http://${TS_IP}:${HUB_PORT}"
  fi
fi
LAN_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}' || true)"
if [ -n "$LAN_IP" ]; then
  echo "LAN:       http://${LAN_IP}:${HUB_PORT}"
fi
echo "=========================================="
echo ""

cd backend
exec uv run uvicorn app.main:app --host 0.0.0.0 --port "$HUB_PORT"
