#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: docker is required" >&2
  exit 1
fi

if [ ! -f .env ]; then
  cp .env.example .env
  RAND_JWT="$(openssl rand -hex 32 2>/dev/null || python3 -c 'import secrets; print(secrets.token_hex(32))')"
  RAND_PG="$(openssl rand -hex 16 2>/dev/null || python3 -c 'import secrets; print(secrets.token_hex(16))')"
  sed -i "s|JWT_SECRET=.*|JWT_SECRET=${RAND_JWT}|" .env
  sed -i "s|POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${RAND_PG}|" .env
  sed -i "s|DATABASE_URL=.*|DATABASE_URL=postgresql+asyncpg://agenthub:${RAND_PG}@127.0.0.1:5432/agenthub|" .env
  echo "[AgentHub] Created .env with random POSTGRES_PASSWORD and JWT_SECRET"
fi

set -a
# shellcheck source=/dev/null
source .env
set +a

docker compose up -d --build

HUB_PORT="${HUB_PORT:-8000}"
echo ""
echo "[AgentHub] Running via Docker Compose on port ${HUB_PORT}"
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
