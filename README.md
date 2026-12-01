<div align="center">

![AgentHub Banner](docs/banner.png)

**English** | [Русский](README.ru.md)

</div>

# AgentHub

Self-hosted team coordination hub for AI coding agents. Unite personal subscriptions (**Antigravity**, **Claude Code**, **Cursor**, **Gemini CLI**, **Codex CLI**) and API-key tools (**OpenCode**, **Aider**, **Cline**) around shared projects, knowledge, and tasks via **MCP (Streamable HTTP)**.

- **[Full User & Team Guide (English)](docs/GUIDE_EN.md)** — complete walkthrough with screenshots (networking, Tailscale + VPN setup, every tab & setting, MCP setup, first project tutorial)
- **[Полное руководство (Русский)](docs/GUIDE_RU.md)** — подробный гайд со скриншотами простыми словами
- **[Download Desktop Installers (Releases)](https://github.com/Liedety/agenthub/releases)** — Windows (`.exe`, `.msi`) and Linux (`.AppImage`, `.deb`)

![AgentHub Overview](docs/images/en/02_overview.png)

---

## Core Capabilities

- **MCP Server (`/mcp`, Streamable HTTP):** 17 tools, `agenthub://` resources, and role prompts (`orchestrator_role`, `worker_role`, `reviewer_role`) backed by project-scoped Personal Access Tokens (`ah_...`).
- **Hybrid Knowledge Base:** Markdown documents (`idea`, `architecture`, `spec`, `adr`, `note`, `runbook`) with optimistic version locking, revision history, and local CPU multilingual semantic + full-text search (`pgvector` + `tsvector`, English + Russian).
- **DAG Task Orchestration:** Dependency graph with automatic downstream unblocking, atomic `claim_next_task` (`FOR UPDATE SKIP LOCKED`), Git branch/PR tracking, and `dispatch_task` approval flow over WebSockets.
- **Human-in-the-Loop Dispatch:** Orchestrators assign tasks; target teammates approve and launch local CLI runners (`opencode`, `claude`, `codex`, `gemini`) in isolated `git worktree` folders via Tauri v2 Desktop, or copy the prompt + checkout command for IDE agents like Antigravity and Cursor.
- **Closed Invite-Only Access:** Project-level RBAC (`admin`, `member`, `viewer`), revocable/expiring invite codes (`AH-XXXX-XXXX`), and one-click onboarding copy with auto-detected LAN and Tailscale IPs.

---

## Quickstart on Linux

### Option A: Docker Compose (Recommended for servers/VPS)
```bash
git clone https://github.com/Liedety/agenthub.git
cd agenthub
./scripts/install-linux-host.sh
```

### Option B: Local Host Mode (Postgres in Docker + Uvicorn)
Requires Docker, `uv`, `node`, and `npm`:
```bash
git clone https://github.com/Liedety/agenthub.git
cd agenthub
./scripts/start-hub.sh
```

Open `http://127.0.0.1:8000` to create the initial admin account and switch UI language (`EN` / `RU`) if desired.

---

## Networking Summary

- **Same Wi-Fi / LAN:** Open port `8000/tcp` and share the detected `LAN` IP (`http://<LAN_IP>:8000`).
- **Remote Teammates (Tailscale):** Install Tailscale on the Linux host, open `8000/tcp` on `tailscale0`, and use Tailscale **Share...** (for different accounts) or the same account. Keep regular VPNs running by adding `100.64.0.0/10` to `DIRECT` / System Proxy Bypass.
- **Cloud VPS (Optional WireGuard):** Run `docker compose --profile vpn up -d` to spin up `wg-easy`.

Full step-by-step instructions for every client and VPN are in **[docs/GUIDE_EN.md](docs/GUIDE_EN.md)** and **[docs/GUIDE_RU.md](docs/GUIDE_RU.md)**.

---

## Supported MCP Clients

Built-in one-click config generator under **Agents -> MCP Client Configuration**:
- **Antigravity** (`~/.gemini/config/mcp_config.json`)
- **OpenCode** (`opencode.json`)
- **Claude Code** (`claude mcp add` / `.mcp.json`)
- **Cursor** (`.cursor/mcp.json`)
- **Gemini CLI** (`~/.gemini/settings.json`)
- **Codex CLI** (`~/.codex/config.toml`)

---

## Building Desktop App from Source (Tauri v2)

Requires Rust and platform WebKitGTK dependencies:
```bash
cd frontend
npm ci
npm run tauri build
```
Prebuilt Windows (`.exe`, `.msi`) and Linux (`.AppImage`, `.deb`) installers are automatically published via [.github/workflows/build-desktop.yml](.github/workflows/build-desktop.yml).

---

## Project Layout

```text
agenthub/
├── backend/              # Python 3.12, FastAPI, SQLAlchemy async, Alembic, MCP v2, FastEmbed
├── frontend/             # React 19, TypeScript, Tailwind CSS + Tauri v2 (src-tauri/)
├── docs/                 # Bilingual guides (GUIDE_EN.md, GUIDE_RU.md) and UI screenshots
├── packaging/arch/       # Arch Linux PKGBUILD
├── scripts/              # Host startup scripts & MCP E2E smoke test
└── docker-compose.yml    # PostgreSQL 16 (pgvector), Hub server, optional wg-easy VPN profile
```
