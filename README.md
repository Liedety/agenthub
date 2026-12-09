<div align="center">

![AgentHub Banner](docs/banner.png)

**English** | [Русский](README.ru.md)

</div>

# AgentHub

Self-hosted team coordination hub for AI coding agents. Unite personal subscriptions (**Antigravity**, **Claude Code**, **Cursor**, **Gemini CLI**, **Codex CLI**) and API-key tools (**OpenCode**, **Aider**, **Cline**) around shared projects, knowledge, and tasks via **MCP (Streamable HTTP)**.

- **[Full User & Team Guide (English)](docs/GUIDE_EN.md)** — complete walkthrough with screenshots (1-click built-in desktop server, Tailscale + VPN setup, in-app updates, every tab & setting, MCP setup, first project tutorial)
- **[Полное руководство (Русский)](docs/GUIDE_RU.md)** — подробный гайд со скриншотами простыми словами
- **[Download Desktop Installers (Releases)](https://github.com/Liedety/agenthub/releases)** — Windows (`.exe`, `.msi`) and Linux (`.AppImage`, `.deb`) with built-in Hub Server & in-app GitHub updates

![AgentHub Overview](docs/images/en/02_overview.png)

---

## Core Capabilities

- **1-Click Built-in Server (Windows & Linux Desktop):** Launch a full AgentHub server directly inside **AgentHub Desktop** on port `:8000` (`0.0.0.0`) with zero Docker, PostgreSQL, or terminal setup — ready for local Wi-Fi/LAN or remote **Tailscale** teammates.
- **In-App GitHub Updates:** Automatically checks GitHub Releases (`Liedety/agenthub`) and updates cleanly inside the app (self-replacing Linux `.AppImage` + one-click restart, or Windows installer auto-launch).
- **MCP Server (`/mcp`, Streamable HTTP):** 22 tools (`wait_for_task`, `get_agent_brief`, `create_project`, `update_project`, `delete_task`, specs, DAG tasks, messaging), `agenthub://` resources, and role prompts (`orchestrator_role`, `worker_role`, `reviewer_role`) backed by PAT tokens (`ah_...`), with 1-click local MCP install & live connection test.
- **Hybrid Knowledge Base:** Markdown documents (`idea`, `architecture`, `spec`, `adr`, `note`, `runbook`) with optimistic version locking, revision history, and hybrid semantic + keyword RRF search (SQLite built-in engine in Desktop mode; `pgvector` + `fastembed` + `tsvector` in Docker/Postgres mode).
- **DAG Task Orchestration:** Dependency graph with automatic downstream unblocking, atomic `claim_next_task`, Git branch/PR tracking, and `dispatch_task` approval flow over WebSockets.
- **Human-in-the-Loop Dispatch:** Orchestrators assign tasks; target teammates approve and launch local CLI runners (`opencode`, `claude`, `codex`, `gemini`) in isolated `git worktree` folders via Desktop, or copy the prompt + checkout command for IDE agents like Antigravity and Cursor.
- **Closed Invite-Only Access:** Project-level RBAC (`admin`, `member`, `viewer`), revocable/expiring invite codes (`AH-XXXX-XXXX`), and one-click onboarding copy with auto-detected Tailscale and LAN IPs.

---

## Quickstart

### Option A: Desktop App Built-in Server (Recommended for Windows & Linux)

No Docker, PostgreSQL, or terminal configuration required:

1. Download the installer for your OS from **[Releases](https://github.com/Liedety/agenthub/releases)**:
   - **Windows:** `AgentHub_0.2.2_x64-setup.exe` or `.msi`
   - **Linux:** `AgentHub_0.2.2_amd64.AppImage` (`chmod +x` and run) or `.deb`
2. Open **AgentHub**, switch to the **Host on This PC** tab on the sign-in screen (or open **Settings -> Built-in Hub Server**), and click **Start Hub Server**.
3. Create your initial admin account right in the window.
4. Copy the auto-detected **Tailscale** (`http://100.x.y.z:8000`) or **LAN** URL and send an invite code (`Access -> Create Invite`) to teammates.

### Option B: Headless Server / VPS (Docker Compose + PostgreSQL + pgvector)

For 24/7 headless Linux servers requiring PostgreSQL + `pgvector` + `FastEmbed` ONNX embeddings:
```bash
git clone https://github.com/Liedety/agenthub.git
cd agenthub
./scripts/install-linux-host.sh
```
Or run Postgres in Docker + local Uvicorn (`./scripts/start-hub.sh`). Open `http://127.0.0.1:8000` to create the admin account and switch UI language (`EN` / `RU`).

---

## Networking Summary (Tailscale & LAN)

- **Remote Teammates (Tailscale):** Install Tailscale on both your host PC (Windows or Linux) and teammates' PCs. Click **Share...** on the host machine in Tailscale Admin Console for teammates using a different Google/GitHub account. Allow port `8000/tcp` in your OS firewall and add `100.64.0.0/10` to `DIRECT` / System Proxy Bypass if you keep a regular VPN running.
- **Same Wi-Fi / LAN:** Allow port `8000/tcp` and share the auto-detected `LAN` IP (`http://<LAN_IP>:8000`).
- **Cloud VPS (Optional WireGuard):** Run `docker compose --profile vpn up -d` to spin up `wg-easy`.

Full step-by-step instructions for every OS, VPN client, and screen are in **[docs/GUIDE_EN.md](docs/GUIDE_EN.md)** and **[docs/GUIDE_RU.md](docs/GUIDE_RU.md)**.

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

## Project Layout

```text
agenthub/
├── backend/              # Python 3.12, FastAPI, SQLAlchemy async (SQLite + PostgreSQL/pgvector), MCP v2
├── frontend/             # React 19, TypeScript, Tailwind CSS + Tauri v2 Desktop (host server + updater)
├── docs/                 # Bilingual guides (GUIDE_EN.md, GUIDE_RU.md) and UI screenshots
├── packaging/arch/       # Arch Linux PKGBUILD
├── scripts/              # PyInstaller sidecar builder, host scripts, & MCP E2E smoke test
└── docker-compose.yml    # Optional headless PostgreSQL 16 (pgvector), Hub server, wg-easy VPN profile
```
