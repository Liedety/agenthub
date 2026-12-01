#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [ ! -f .env ]; then
  cp .env.example .env
  RAND_JWT="$(openssl rand -hex 32 2>/dev/null || python3 -c 'import secrets; print(secrets.token_hex(32))')"
  RAND_PG="$(openssl rand -hex 16 2>/dev/null || python3 -c 'import secrets; print(secrets.token_hex(16))')"
  sed -i "s|JWT_SECRET=.*|JWT_SECRET=${RAND_JWT}|" .env
  sed -i "s|POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${RAND_PG}|" .env
  sed -i "s|DATABASE_URL=.*|DATABASE_URL=postgresql+asyncpg://agenthub:${RAND_PG}@127.0.0.1:5432/agenthub|" .env
  echo "[AgentHub] Created .env from .env.example with random secrets"
fi

set -a
# shellcheck source=/dev/null
source .env
set +a

if [ "${FASTEMBED_CACHE_DIR:-}" = "/app/.fastembed_cache" ] || [ -z "${FASTEMBED_CACHE_DIR:-}" ]; then
  export FASTEMBED_CACHE_DIR="${ROOT_DIR}/.fastembed_cache"
elif [[ "${FASTEMBED_CACHE_DIR}" != /* ]]; then
  export FASTEMBED_CACHE_DIR="${ROOT_DIR}/${FASTEMBED_CACHE_DIR}"
fi
mkdir -p "$FASTEMBED_CACHE_DIR"

echo "[AgentHub] Starting PostgreSQL (pgvector)..."
docker compose up -d db

echo "[AgentHub] Waiting for PostgreSQL healthcheck..."
for _ in $(seq 1 30); do
  if docker compose exec -T db pg_isready -U "${POSTGRES_USER:-agenthub}" -d "${POSTGRES_DB:-agenthub}" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

# Ensure the PostgreSQL role password matches .env even if the volume was initialized earlier
if [ -n "${POSTGRES_PASSWORD:-}" ]; then
  docker compose exec -T db psql -U "${POSTGRES_USER:-agenthub}" -d "${POSTGRES_DB:-agenthub}" \
    -c "ALTER USER \"${POSTGRES_USER:-agenthub}\" WITH PASSWORD '${POSTGRES_PASSWORD}';" >/dev/null
fi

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
