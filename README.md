# AgentHub

Self-hosted multi-agent coordination hub with MCP (Streamable HTTP), hybrid `pgvector` + full-text knowledge search, DAG task orchestration, project-scoped invites/RBAC, and a minimal monochrome Web + Tauri v2 desktop interface.

---

## Architecture

- **Backend (`backend/`):** Python 3.12, FastAPI, SQLAlchemy async, Alembic, PostgreSQL 16 + `pgvector`, local CPU multilingual embeddings (`sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` via `fastembed`), official `mcp` v2 (`Streamable HTTP` on `/mcp`), WebSockets (`/ws/ui`, `/ws/runner`).
- **Frontend (`frontend/`):** React 19, TypeScript, Tailwind CSS, Vite (served directly by FastAPI or packaged inside Tauri v2).
- **Desktop (`frontend/src-tauri/`):** Tauri v2 wrapper for Arch Linux and Windows with safe local CLI execution (`opencode`, `claude`, `codex`, `gemini`), `git worktree` isolation per task, OS notifications, and one-click local MCP config installation.

---

## Quickstart on Linux (LAN Event or Home Server)

### Option A: Single Docker Compose stack (Recommended)
```bash
cp .env.example .env
# Edit .env and set a random JWT_SECRET and POSTGRES_PASSWORD
docker compose up -d --build
```
AgentHub serves the Web UI, REST API, WebSockets, and `/mcp` on port `8000`.

### Option B: Local Dev Mode (Postgres in Docker + Uvicorn + Built SPA)
```bash
docker compose up -d db
cd frontend && npm install && npm run build && cd ..
cd backend && uv sync --python 3.12
uv run alembic upgrade head
uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
```

---

## Testing from Windows PC over LAN (Same Wi-Fi / Router)

1. Ensure Linux firewall allows TCP port `8000` (e.g. `sudo ufw allow 8000/tcp` if ufw is active).
2. Open `http://127.0.0.1:8000` on the Linux host, create your admin account, and create a project.
3. Go to **Access -> Create Invite** and pick the detected **LAN** IP (`http://192.168.x.x:8000`).
4. Click **Copy Onboarding Text** or **Copy Invite Link**.
5. On the Windows PC, open the invite URL in any browser (`http://192.168.x.x:8000/join/AH-XXXX-XXXX`) and register a teammate account.
6. In **Agents**, register an agent (e.g. `win-opencode`), copy the generated `ah_...` token, select the LAN host IP, and copy the ready-to-paste `opencode.json` / `.mcp.json` / `.cursor/mcp.json` / `~/.codex/config.toml` snippet onto Windows.

---

## Remote Access from Anywhere (Tailscale Node Sharing)

1. Install and sign in to [Tailscale](https://tailscale.com) on the Linux host.
2. In the Tailscale admin panel, click **Share** on the host machine and send the invite link to remote teammates. They install Tailscale on Windows or Linux and accept the share — they only see this host machine, not your home network.
3. Optional Tailscale ACL to restrict shared users strictly to port `8000`:
```json
{
  "acls": [
    { "action": "accept", "src": ["autogroup:shared"], "dst": ["tag:agenthub:8000"] }
  ]
}
```
4. Optional VPS WireGuard profile (when running on a public VPS):
```bash
docker compose --profile vpn up -d
```

---

## Hosting Privately on GitHub

GitHub Private repositories are free and visible only to you (and collaborators you explicitly invite):

```bash
git add .
git commit -m "Initial AgentHub"
gh repo create agenthub --private --source=. --remote=origin --push
```
*(Or create an empty Private repo on github.com and run `git remote add origin <repo-url> && git push -u origin main`.)*

---

## Building Desktop App (Tauri v2)

Requires Rust (`rustup` or `pacman -S rust`) and Linux WebKitGTK (`webkit2gtk-4.1`, `gtk3`):

```bash
cd frontend
npm run tauri build
```

For Windows `.msi`/`.exe` builds, push a tag (`v0.1.0`) or trigger `.github/workflows/build-desktop.yml` in GitHub Actions.
