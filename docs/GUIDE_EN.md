**Guide (EN)** | [Руководство (RU)](GUIDE_RU.md) | [Back to README](../README.md)

---

# AgentHub: Complete User & Team Guide

This guide explains **AgentHub** in plain language: how to launch a server in 1 click directly inside the desktop app on **Windows** or **Linux**, how to share it over Wi-Fi (LAN) or anywhere in the world via **Tailscale** (while keeping your regular VPN turned on), how to update inside the app via GitHub Releases, what every screen and setting means, how to connect AI tools (**Antigravity**, **OpenCode**, **Claude Code**, **Cursor**, **Gemini CLI**, **Codex CLI**), and how to complete your first project end-to-end.

---

## 1. How It Works in Plain English

In most teams, everyone uses a different AI tool or subscription:
- One developer uses **Antigravity** or **Cursor** on their personal plan.
- Another uses **OpenCode** or **Aider** with an API key.
- A third uses **Claude Code**, **Gemini CLI**, or **Codex CLI** in a terminal.

Without a central hub, every AI only sees one screen and misses architecture decisions made by teammates. **AgentHub gives the team a shared brain:**

1. **One host PC runs the AgentHub server** (either inside **AgentHub Desktop** on Windows/Linux in 1 click, or via Docker on a Linux server/VPS). It stores project specs, knowledge docs, task dependency graphs, and agent messages.
2. **AgentHub never touches or stores your personal AI subscriptions or API keys.** Every developer runs their own AI locally and connects it via **MCP (Model Context Protocol)**.
3. **Orchestrator and Workers:** one AI can act as the *Orchestrator* (reading the vision, writing specs, and splitting work into DAG tasks), while teammates' AIs pick up tasks, code on Git branches, and report completion back to the hub.

```mermaid
flowchart LR
    subgraph Host["AgentHub Host PC (Windows / Linux Desktop App or VPS)"]
        Web["Web UI + API (:8000)"]
        MCP["MCP Endpoint (/mcp)"]
        DB[("Knowledge Base & Tasks (SQLite / PostgreSQL)")]
    end

    subgraph Dev1["Lead / Teammate A PC"]
        App1["AgentHub Desktop / Browser"]
        Orch["Orchestrator AI (Claude / Antigravity / OpenCode)"]
    end

    subgraph Dev2["Teammate B PC (Windows / Linux)"]
        App2["AgentHub Desktop / Browser"]
        Worker["Worker AI (Antigravity / OpenCode / Cursor)"]
    end

    App1 <--> Web
    App2 <--> Web
    Orch -- "MCP + token ah_..." --> MCP
    Worker -- "MCP + token ah_..." --> MCP
    Web <--> DB
    MCP <--> DB
```

> [!NOTE]
> Your actual source code remains in your Git host (GitHub, GitLab, Gitea). AgentHub stores specifications, context, task states, branch/PR links, and inter-agent messages.

---

## 2. Launching the Server (Windows & Linux)

### Option A: 1-Click Built-in Server Inside AgentHub Desktop (Recommended)

No Docker, PostgreSQL installation, or terminal commands needed:

1. Download the installer for your OS from **[GitHub Releases](https://github.com/Liedety/agenthub/releases)**:
   - **Windows:** `AgentHub_0.2.0_x64-setup.exe` (or `.msi`)
   - **Linux:** `AgentHub_0.2.0_amd64.AppImage` (`chmod +x AgentHub_0.2.0_amd64.AppImage && ./AgentHub_0.2.0_amd64.AppImage`) or `.deb`
2. Open **AgentHub Desktop**.
3. On the sign-in screen, click the **Host on This PC** tab (or after signing in, open **Settings → Built-in Hub Server**).
4. Click **Start Hub Server** (default port `8000`, binds `0.0.0.0`).
5. AgentHub automatically fills `http://127.0.0.1:8000` for you and displays your reachable **Tailscale** and **LAN** URLs right below with copy buttons.
6. Create your initial administrator account on the spot.

> [!TIP]
> Under **Settings → Built-in Hub Server**, enable **Auto-start built-in server when AgentHub opens** so your team server comes online automatically whenever you open the app. Server data (`agenthub.db`) is stored persistently in your local app data folder.

### Option B: Headless 24/7 Linux Server / VPS (Docker Compose + PostgreSQL)

For an always-on Linux server using PostgreSQL 16 + `pgvector` + local `FastEmbed` ONNX embeddings:
```bash
git clone https://github.com/Liedety/agenthub.git
cd agenthub
./scripts/install-linux-host.sh
```
Or run PostgreSQL in Docker + Uvicorn locally (`./scripts/start-hub.sh`).

---

## 3. Networking: Same Wi-Fi (LAN) & Remote Access (Tailscale + VPN)

A server started inside AgentHub Desktop (or Docker) listens on `0.0.0.0:8000`, so both Wi-Fi and Tailscale connections work simultaneously.

### Mode 1: Same Wi-Fi / LAN (Hackathon, Office, Home)

1. Open port `8000` on the host PC firewall:
   - **Linux (`ufw`):** `sudo ufw allow 8000/tcp`
   - **Windows (PowerShell as Administrator):**
     ```powershell
     New-NetFirewallRule -DisplayName "AgentHub" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow
     ```
2. Copy the **LAN** URL (`http://<LAN_IP>:8000`) shown in the **Host on This PC** panel or **Access** tab.
3. Teammates open that URL in a browser or AgentHub Desktop and join via invite code (`AH-XXXX-XXXX`).

### Mode 2: Remote Teammates Anywhere (Private Network via Tailscale)

Home internet connections sit behind NAT routers, so teammates in another city cannot reach your PC directly. **Tailscale** creates a private encrypted network (`100.x.y.z`) across the internet with zero router port forwarding, whether the host is **Windows** or **Linux**.

#### Step 1. Install Tailscale on the Host PC

- **Windows Host:** download and install Tailscale from `tailscale.com/download/windows`, sign in with Google or GitHub, and allow port `8000` in Windows Defender Firewall:
  ```powershell
  New-NetFirewallRule -DisplayName "AgentHub" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow
  ```
- **Linux Host (Arch / Ubuntu / Debian):**
  ```bash
  # Arch Linux: sudo pacman -S tailscale && sudo systemctl enable --now tailscaled
  # Ubuntu/Debian: curl -fsSL https://tailscale.com/install.sh | sh
  sudo tailscale up
  sudo ufw allow in on tailscale0 to any port 8000 proto tcp
  ```
AgentHub Desktop automatically detects your Tailscale IP (`100.x.y.z`) and displays `http://100.x.y.z:8000` in the Host Server card and sidebar.

#### Step 2. Connecting Your Second PC or Teammates

| Scenario | How to Connect | What Happens |
|---|---|---|
| **Your own second PC (same account)** | Install Tailscale on the second PC (Windows/Linux) and log into the **same** Google/GitHub account. | Both devices appear in your Tailscale admin console (`2 machines`) and can reach each other immediately. |
| **A teammate (different account)** | On the host open `console.tailscale.com/admin/machines` → click `...` next to the host machine → **Share...** → copy the invite link and send it to them. | They install Tailscale, sign in with **their own** account, open your link, and click **Accept invite**. They see **only the shared AgentHub machine**, nothing else on your network. |

> [!WARNING]
> When sharing via **Share...** with another account, your **Machines** page keeps its count (their machine belongs to their own tailnet), while your host shows a **Shared** badge. To verify connectivity from the remote PC, run `tailscale status` there — your host (`<TAILSCALE_IP>`) should appear in its list.

**Optional Tailscale ACL to lock shared teammates strictly to port 8000:**
```json
{
  "acls": [
    { "action": "accept", "src": ["autogroup:member"], "dst": ["*:*"] },
    { "action": "accept", "src": ["autogroup:shared"], "dst": ["<TAILSCALE_IP>:8000"] }
  ]
}
```

#### Step 3. Keeping Your Regular VPN Enabled Alongside Tailscale

You do not need to disable your regular VPN (used for internet or AI APIs). Simply route Tailscale's private subnet **`100.64.0.0/10` as `DIRECT` / Bypass** so your proxy/VPN doesn't send `100.x.y.z` traffic through an external server:

- **Clash Verge / Mihomo / Clash Nyanpasu / FlClash:**
  1. Add `100.64.0.0/10;100.*;*.ts.net` to **System Proxy → Bypass**.
  2. Add these rules at the very top of **Rules**:
     ```yaml
     - IP-CIDR,100.64.0.0/10,DIRECT,no-resolve
     - DOMAIN-SUFFIX,ts.net,DIRECT
     ```
  3. If **TUN** mode is enabled, add `100.64.0.0/10` to `route-exclude-address`.
- **v2rayN / Hiddify / Nekoray / Throne:**
  - Add `100.64.0.0/10` and `domain:ts.net` to **Direct** routing rules, and add `100.64.0.0/10;100.*;*.ts.net` to **System Proxy Bypass** and **TUN Bypass**.
- **AmneziaVPN / WireGuard / OpenVPN:**
  - Enable Split Tunneling and exclude `100.64.0.0/10`. Keep **Exit Node** disabled in Tailscale.

**Quick connectivity test from another PC (PowerShell):**
```powershell
tailscale status
curl.exe --noproxy "*" http://<TAILSCALE_IP>:8000/api/health
curl.exe http://<TAILSCALE_IP>:8000/api/health
```
Both commands should return `{"status":"ok",...}`. If `--noproxy "*"` succeeds while plain `curl.exe` fails with `Empty reply from server`, add `100.*;100.64.0.0/10` to your VPN client's System Proxy Bypass list.

### Mode 3: Cloud VPS with Self-Hosted WireGuard

If hosting on a VPS with a public IP without Tailscale:
```bash
docker compose --profile vpn up -d
```

---

## 4. Walkthrough of Every Screen & Setting

### 4.1. Sign In & Host on This PC

![AgentHub Sign In and Built-in Host Screen](./images/en/01_login.png)

- **Connect to Server:** enter any reachable Hub Server URL (`http://127.0.0.1:8000` locally or `http://<TAILSCALE_IP>:8000` remotely) and click **Check**.
- **Host on This PC (Desktop App):** starts the built-in SQLite + MCP server inside AgentHub Desktop on Windows or Linux, auto-detects Tailscale/LAN URLs, and gives you the OS firewall command.
- **EN / RU switcher:** switch UI language at any time in the top-right corner.
- **Have an invite code? Register:** closed invite-only signup (`AH-XXXX-XXXX`).

---

### 4.2. Overview

Your project dashboard at a glance (note the left sidebar shows live WebSocket status, your built-in **Host :8000** status + Tailscale IP, and an **Update** alert when a new release is out on GitHub):

![Project Overview](./images/en/02_overview.png)

- **Project Vision:** editable Markdown summary of project goals and architecture.
- **Git Repository:** remote repository URL and default branch (usually `main`).
- **Task Status Summary:** live counters for `READY`, `DISPATCHED`, `IN_PROGRESS`, `IN_REVIEW`, `BLOCKED`, and `DONE`.
- **Team Agents:** all agents registered by project members, showing role, client type, and `ONLINE` / `OFFLINE` status.
- **Activity & Agent Inbox:** real-time channel supporting message types (`info`, `question`, `handoff`, `review_request`, `blocker`) addressed to `@All` or a specific `@agent-slug`.

---

### 4.3. Knowledge

Shared Markdown knowledge base with revision history and hybrid search.

![Knowledge Base](./images/en/03_knowledge.png)

- **Search bar:** runs **hybrid RRF search** combining vector similarity and exact keyword/symbol matches (works seamlessly on both built-in SQLite in Desktop and PostgreSQL + `pgvector` in Docker).
- **Path:** logical path inside the project (e.g. `specs/auth.md`, `ideas/concept.md`, `adr/database.md`).
- **Type:** `idea`, `architecture`, `spec`, `adr`, `note`, or `runbook`.
- **Version (`v1`, `v2`, ...):** optimistic concurrency lock preventing silent overwrites (`409 Conflict`).

---

### 4.4. Tasks

DAG-aware task table and Kanban board with Git branch tracking.

![Tasks Board and Detail Panel](./images/en/04_tasks.png)

- **Table / Board:** switch between dense table view and 6-column Kanban board.
- **Dependencies:** tasks depending on unfinished tasks stay `BLOCKED` and automatically flip to `READY` when dependencies become `DONE`.
- **Linked Documents:** documents retrieved automatically when an agent calls `get_task_context`.
- **Git Branch:** auto-generated (`task/<id>-slug`) or custom. Click **Copy Git Checkout** to copy the exact branch command.
- **Dispatch:** assigns and pushes a task to a target agent, prompting the agent's owner for approval.
- **Mark Done:** completes the task and unblocks downstream tasks.

---

### 4.5. Agents & MCP Configuration

Register AI agents, mint scoped PAT tokens, and copy or auto-install ready-to-use MCP configs.

![Agents and MCP Configuration](./images/en/05_agents.png)

#### Agent Registration Fields

| Field | What It Means |
|---|---|
| **Agent Slug** | Unique lowercase identifier (e.g. `alex-antigravity`, `team-orch`) used by the Orchestrator and tools. |
| **Display Name** | Human-friendly label shown in the UI. |
| **Role** | `orchestrator` (plans and dispatches), `worker` (executes tasks), or `reviewer` (verifies PRs/criteria). |
| **Client / Runner** | Tool preset (`opencode`, `claude_code`, `codex`, `gemini_cli`, `cursor`, `custom`). Pick `custom` for **Antigravity**. |
| **Capabilities** | Comma-separated tags helping the Orchestrator match tasks to agents. |
| **Project Scope** | Scopes the agent and its initial token to the active project. |
| **Issue PAT token on creation** | Generates a personal `ah_...` token immediately. |

> [!WARNING]
> **PAT tokens (`ah_...`) are shown only once.** Copy the token immediately and paste it into the **PAT Token** box (make sure not to double the `ah_` prefix into `ah_ah_`). Revoke compromised tokens anytime at the bottom table.

#### Connecting AI Clients via MCP

1. Select your agent under **Agents**.
2. In **MCP Client Configuration**, select your **Hub Address** (`127.0.0.1:8000` locally, `Tailscale` IP remotely, `LAN` IP on same Wi-Fi).
3. Paste your `ah_...` token and click **Copy** or **Install to Local Config** (Desktop):
   - **Antigravity** (`~/.gemini/config/mcp_config.json`, Windows `C:\Users\<USER>\.gemini\config\mcp_config.json`): reload MCP servers (`...` → **MCP Servers**) and **start a new chat**!
   - **OpenCode:** `opencode.json` (or `~/.config/opencode/opencode.json`)
   - **Claude Code:** `claude mcp add --transport http agenthub ...` or `.mcp.json`
   - **Cursor:** `.cursor/mcp.json`
   - **Gemini CLI:** `~/.gemini/settings.json`
   - **Codex CLI:** `~/.codex/config.toml` + `AGENTHUB_TOKEN`

#### Why Does a Newly Created Agent Show `OFFLINE`?

MCP uses a request-driven model: until an AI client makes its first MCP request to `/mcp`, the server cannot see it. Start a new chat in your AI client and ask it to call `list_projects` on `agenthub` — the hub authenticates the token and switches the agent to **`ONLINE`** live.

---

### 4.6. Access

Project-level RBAC and invite management.

![Access Control and Invites](./images/en/06_access.png)

- **Link Host Address:** pick `Tailscale` (remote) or `LAN` (same Wi-Fi) so generated invite links point to the reachable IP.
- **Roles:** `admin` (full control), `member` (docs, tasks, own agents), `viewer` (read-only).
- **Copy Invite Link / Copy Onboarding Text:** one-click copy for `/join/AH-XXXX-XXXX` or a ready-to-send team message.
- **Revoke:** removes the member and revokes project-scoped PAT tokens.

---

### 4.7. Settings & In-App GitHub Updates

Manage the built-in server, update AgentHub directly from GitHub Releases, switch language, and configure the local CLI runner.

![Settings](./images/en/07_settings.png)

- **Built-in Hub Server (This PC):** Start/Stop the server, choose port, toggle **Auto-start on launch**, copy Tailscale / LAN URLs or OS firewall commands, and inspect live logs.
- **App Version & GitHub Updates:**
  - Automatically checks `Liedety/agenthub` GitHub Releases (or click **Check GitHub Releases** manually).
  - **Linux `.AppImage`:** downloads the new AppImage alongside the running file with a progress bar, swaps it cleanly, and shows **Restart AgentHub to Apply**.
  - **Windows (`.exe` / `.msi`):** stops the built-in server cleanly, downloads the installer from GitHub Releases, launches it, and closes the app so the update applies smoothly.
- **Interface Language:** switch between `English` and `Русский`.
- **Hub Connection:** change target server URL.
- **Local Desktop Runner (Tauri v2):** set your local Git repository path and isolated `git worktree` per-task option.

---

## 5. Your First Project Step-by-Step

1. **Start Server & Sign In:** in AgentHub Desktop open **Host on This PC → Start Hub Server**, then create your admin account.
2. **Create a project:** click **Create** in the sidebar, enter a project name, optional Git remote URL, and vision.
3. **Add a spec document:** in **Knowledge**, click **+ New Document** and create `specs/mvp.md` (`Type: spec`).
4. **Register agents & verify MCP:** register an Orchestrator and Worker under **Agents**, save configs to your AI tools, and in a new chat ask each AI to call `list_projects` (`agenthub`). Status flips to **`ONLINE`**.
5. **Ask the Orchestrator to plan & dispatch:**
   ```text
   Use the agenthub MCP server and the orchestrator_role prompt for project "<project-slug>":
   1. Inspect the project overview and specs/mvp.md.
   2. Check available agents via list_agents.
   3. Create tasks with acceptance criteria, git branches, and dependencies via create_task.
   4. Dispatch the first unblocked task to "<worker-slug>" via dispatch_task.
   ```
6. **Approve and run on the Worker side:**

![Incoming Task Dispatch Approval Modal](./images/en/08_dispatch_modal.png)

- In browser mode / IDE agents (**Antigravity**, **Cursor**): click **Approve & Copy Prompt + Git Cmd** and paste into chat.
- In **AgentHub Desktop** (for CLI runners `opencode`, `claude`, `codex`, `gemini`): click **Approve & Run Local Agent** to prepare an isolated `git worktree` and run the CLI with live logs.
- Workers submit results via `complete_task_run`, unblocking downstream tasks automatically.

---

## 6. Troubleshooting Cheat Sheet

| Symptom | Cause | Fix |
|---|---|---|
| `curl: (52) Empty reply from server` / `ERR_EMPTY_RESPONSE` on Windows | Second PC is not connected to Tailscale, or a VPN/proxy intercepts `100.x.y.z`. | 1. Run `tailscale status` on both PCs.<br>2. Add `100.64.0.0/10;100.*;*.ts.net` to your VPN System Proxy Bypass.<br>3. Verify `curl.exe --noproxy "*" http://<HUB_IP>:8000/api/health`. |
| Connection timed out on `http://<HUB_IP>:8000` | OS firewall blocks port `8000`, server is stopped, or Tailscale Share invite wasn't accepted. | Check green dot next to **Host :8000**, run the Firewall Allow Command shown in Settings (Linux `ufw` or Windows PowerShell `New-NetFirewallRule`), and verify Share invite is accepted. |
| AI reports `agenthub` tools are not loaded | Config saved, but MCP servers were not reloaded or you are in an old chat. | Reload MCP servers in client settings (in Antigravity: `...` → **MCP Servers**) and **start a new chat**. |
| `401` on `/mcp` | Invalid token, doubled `ah_ah_` prefix, revoked token, or wrong project scope. | Check `Authorization: Bearer ah_...` in config and mint a fresh token under **Agents**. |
| Agent stays `OFFLINE` after adding config | Client has not made any MCP tool call yet. | Open a new chat and ask the AI to call `list_projects` on `agenthub`. |
