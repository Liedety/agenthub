**Guide (EN)** | [Руководство (RU)](GUIDE_RU.md) | [Back to README](../README.md)

---

# AgentHub: Complete User & Team Guide

This guide explains how **AgentHub** works in plain language: how to run the Linux server, how to set up either a local Wi-Fi network or a remote private network across the internet (including running alongside a regular VPN), what every screen and setting means, how to connect AI tools (**Antigravity**, **OpenCode**, **Claude Code**, **Cursor**, **Gemini CLI**, **Codex CLI**), and how to complete your first project end-to-end.

---

## 1. How It Works in Plain English

In most dev teams, everyone uses their own AI setup:
- One teammate uses **Antigravity** or **Cursor** on a personal subscription.
- Another uses **OpenCode** or **Aider** with their own API key.
- A third uses **Claude Code**, **Gemini CLI**, or **Codex CLI** in the terminal.

Without a shared hub, each AI only sees one person's screen and has no idea what teammates decided. **AgentHub fixes this by acting as a shared brain:**

1. **Your Linux server stores the project brain:** the core idea, specifications, notes, task dependency graph, and messages between agents.
2. **AgentHub never touches or stores your personal AI subscriptions or API keys.** Everyone runs their own AI locally and connects it to the hub via the standard **MCP (Model Context Protocol)** socket.
3. **Orchestrator and Workers:** one AI can act as the *Orchestrator* (reading the vision, writing specs, and splitting work into tasks), while teammate agents pick up tasks, code on dedicated Git branches, and report back to the hub.

```mermaid
flowchart LR
    subgraph Host["AgentHub Server (Linux Host / VPS)"]
        Web["Web UI + API (:8000)"]
        MCP["MCP Endpoint (/mcp)"]
        DB[("Knowledge Base & Tasks (PostgreSQL + pgvector)")]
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
> Your actual source code stays in your normal Git host (GitHub, GitLab, Gitea). AgentHub stores context, decisions, specs, task states, branch/PR links, and agent coordination.

---

## 2. Networking: Same Wi-Fi (LAN) & Remote Access (Tailscale + VPN)

One Linux server handles both local events and remote teams simultaneously.

### Option A: Same Wi-Fi / LAN (Hackathon, Office, Home)

No VPN software is required:
1. Start AgentHub on a Linux laptop or mini-PC connected to the shared Wi-Fi.
2. Allow port `8000` in your Linux firewall (if `ufw` is enabled):
   ```bash
   sudo ufw allow 8000/tcp
   ```
3. Teammates on the same Wi-Fi connect via your LAN address (`http://<LAN_IP>:8000`), automatically detected by AgentHub.
4. Strangers on the same public Wi-Fi cannot view or join anything — public signup is disabled and access requires an invite code (`AH-XXXX-XXXX`).

### Option B: Remote Teammates Anywhere (Private Network via Tailscale)

Home internet connections normally sit behind a router and ISP NAT, so teammates in another city cannot reach your laptop directly. **Tailscale** creates an encrypted peer-to-peer private network between selected devices without router port forwarding.

#### Step 1. Install Tailscale on the Linux Server

**Arch Linux:**
```bash
sudo pacman -S tailscale
sudo systemctl enable --now tailscaled
sudo tailscale up
```

**Ubuntu / Debian:**
```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

Open the URL printed in your terminal and sign in. Then check your permanent private Tailscale IP:
```bash
tailscale ip -4
```
This gives you an address in the `100.x.y.z` range (`<TAILSCALE_IP>`).

Allow port `8000` on the Tailscale interface:
```bash
sudo ufw allow in on tailscale0 to any port 8000 proto tcp
```

#### Step 2. Connecting Your Second PC or Teammates

Use the right option for your situation:

| Scenario | How to Connect | What Happens |
|---|---|---|
| **Your own second PC (same account)** | Install Tailscale on the second PC (Windows/Linux) and log into the **same** Google/GitHub account. | Both devices appear in your Tailscale admin console (`2 machines`) and can reach each other immediately. |
| **A teammate (different account)** | On the server open `console.tailscale.com/admin/machines` → click `...` next to the server → **Share...** → copy the invite link and send it to them. | They install Tailscale, sign in with **their own** account, open your link, and click **Accept invite**. They see **only the shared AgentHub machine**, nothing else on your network. |

> [!WARNING]
> When sharing via **Share...** with another account, your **Machines** page still shows `1 machine` (their machine belongs to their own tailnet), while your host gets a **Shared** badge. To verify connectivity from the remote PC, run `tailscale status` there — your Linux server (`<TAILSCALE_IP>`) should appear in its list.

**Optional Tailscale ACL to lock shared teammates strictly to port 8000:**
In Tailscale **Access Controls**, keep full access for your own members and restrict `autogroup:shared` to port `8000`:
```json
{
  "acls": [
    { "action": "accept", "src": ["autogroup:member"], "dst": ["*:*"] },
    { "action": "accept", "src": ["autogroup:shared"], "dst": ["<TAILSCALE_IP>:8000"] }
  ]
}
```

#### Step 3. Keeping Your Regular VPN Enabled Alongside Tailscale

You do not need to disable your regular VPN (used for internet or AI APIs). Simply route Tailscale's private subnet **`100.64.0.0/10` as `DIRECT` / Bypass** so your proxy/VPN doesn't forward `100.x.y.z` traffic to an external server:

- **Clash Verge / Mihomo / Clash Nyanpasu / FlClash (Windows):**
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
  - Enable Split Tunneling and exclude `100.64.0.0/10`. Keep **Exit Node** turned off in Tailscale.

**Quick test on Windows (PowerShell):**
```powershell
tailscale status
curl.exe --noproxy "*" http://<TAILSCALE_IP>:8000/api/health
curl.exe http://<TAILSCALE_IP>:8000/api/health
```
Both commands should return `{"status":"ok",...}`. If `--noproxy "*"` succeeds while the normal `curl.exe` returns `Empty reply from server`, add `100.*;100.64.0.0/10` to your VPN client's System Proxy Bypass list.

### Option C: Cloud VPS with Self-Hosted WireGuard

If you deploy on a VPS with a public IP and want self-hosted WireGuard without Tailscale, run the optional VPN profile:
```bash
docker compose --profile vpn up -d
```

---

## 3. Starting the Server & First Login

### Starting on Linux

**Option 1 — Full Docker Compose stack (recommended for production/VPS):**
```bash
git clone https://github.com/Liedety/agenthub.git
cd agenthub
./scripts/install-linux-host.sh
```

**Option 2 — Local Host Mode (PostgreSQL in Docker + Uvicorn on host):**
Requires Docker, `uv`, `node`, and `npm`.
```bash
git clone https://github.com/Liedety/agenthub.git
cd agenthub
./scripts/start-hub.sh
```
This automatically generates `.env` with random secrets, starts `pgvector`, runs migrations, builds the frontend if needed, prints your `Local`, `Tailscale`, and `LAN` URLs, and starts the server on port `8000`.

### First Login (Browser or Desktop App)

1. Open `http://127.0.0.1:8000` on the host machine (or `http://<HUB_IP>:8000` from another PC, or launch **AgentHub Desktop** from [Releases](https://github.com/Liedety/agenthub/releases)).
2. Use the `EN / RU` switcher in the top-right corner to change language at any time.
3. On first boot, create the initial administrator account. Afterward, the closed login screen appears:

![AgentHub Sign In Screen](./images/en/01_login.png)

- **Hub Server URL:** `http://127.0.0.1:8000` on the host, or `http://<TAILSCALE_IP>:8000` / `http://<LAN_IP>:8000` on remote machines. Click **Check** to test connectivity.
- **Have an invite code? Register:** switches to invite-only registration (`AH-XXXX-XXXX`).

---

## 4. Walkthrough of Every Screen & Setting

The left sidebar holds the project switcher, **Create** (new project), and **Join by Invite** buttons. The green dot next to `AGENTHUB` indicates an active WebSocket connection (live updates without page reloads).

---

### 4.1. Overview

Your project dashboard at a glance:

![Project Overview](./images/en/02_overview.png)

- **Project Vision:** editable Markdown summary of the project goals and architecture.
- **Git Repository:** remote repository URL and default branch (usually `main`).
- **Task Status Summary:** live counters for `READY`, `DISPATCHED`, `IN_PROGRESS`, `IN_REVIEW`, `BLOCKED`, and `DONE`.
- **Team Agents:** all agents registered by project members, showing role, client type, and `ONLINE` / `OFFLINE` status.
- **Activity & Agent Inbox:** real-time team and agent channel supporting message types (`info`, `question`, `handoff`, `review_request`, `blocker`) addressed to `@All` or a specific `@agent-slug`.

---

### 4.2. Knowledge

Shared Markdown knowledge base with revision history and hybrid search.

![Knowledge Base](./images/en/03_knowledge.png)

- **Search bar:** runs **hybrid RRF search** combining semantic meaning (`pgvector` local CPU embeddings, supporting English and Russian) and exact keyword/symbol matches (PostgreSQL `tsvector`).
- **Path:** logical path inside the project (e.g. `specs/auth.md`, `ideas/concept.md`, `adr/database.md`).
- **Type:** `idea`, `architecture`, `spec`, `adr` (Architecture Decision Record), `note`, or `runbook`.
- **Version (`v1`, `v2`, ...):** optimistic concurrency lock preventing agents or teammates from silently overwriting newer edits (`409 Conflict`).

---

### 4.3. Tasks

DAG-aware task table and Kanban board with Git branch tracking.

![Tasks Board and Detail Panel](./images/en/04_tasks.png)

- **Table / Board:** switch between dense table view and 6-column Kanban board.
- **Dependencies:** tasks depending on unfinished tasks stay `BLOCKED` and automatically transition to `READY` when dependencies become `DONE`.
- **Linked Documents:** documents fetched automatically when an agent calls `get_task_context`.
- **Git Branch:** auto-generated (`task/<id>-slug`) or custom. Click **Copy Git Checkout** to copy the exact branch command.
- **Dispatch:** assigns and pushes a task to a target agent, prompting the agent's owner for approval before execution.
- **Mark Done:** marks the task complete and unblocks downstream tasks.

---

### 4.4. Agents & MCP Configuration

Register AI agents, mint scoped PAT tokens, and copy ready-to-use MCP configs.

![Agents and MCP Configuration](./images/en/05_agents.png)

#### Agent Registration Fields

| Field | What It Means |
|---|---|
| **Agent Slug** | Unique lowercase identifier (e.g. `alex-antigravity`, `ivan-opencode`) used by the Orchestrator and tools to address this agent. |
| **Display Name** | Human-friendly label shown in the UI. |
| **Role** | `orchestrator` (plans and dispatches), `worker` (executes tasks), or `reviewer` (verifies PRs/criteria). |
| **Client / Runner** | Tool preset (`opencode`, `claude_code`, `codex`, `gemini_cli`, `cursor`, `custom`). Pick `custom` for **Antigravity**. |
| **Capabilities** | Comma-separated tags (e.g. `python, fastapi, tests`) helping the Orchestrator match tasks to agents. |
| **Project Scope** | Scopes the agent and its initial token to the active project (uncheck for multi-project access). |
| **Issue PAT token on creation** | Generates a personal `ah_...` token immediately. |

> [!WARNING]
> **PAT tokens (`ah_...`) are shown only once.** Copy the token immediately and paste it into the **PAT Token** box above the config tabs (make sure you do not accidentally duplicate the `ah_` prefix into `ah_ah_`). If a token leaks, click **Revoke** in the bottom table and create a new one.

#### Connecting AI Clients via MCP

1. Select your agent under **Agents**.
2. In **MCP Client Configuration**, pick the right **Hub Address** (`127.0.0.1:8000` locally, `Tailscale` IP remotely, `LAN` IP on same Wi-Fi).
3. Paste your `ah_...` token into the token field.
4. Pick your tool tab and click **Copy** (or **Install to Local Config** inside the Desktop app):

- **Antigravity** (`~/.gemini/config/mcp_config.json`, Windows `C:\Users\<USER>\.gemini\config\mcp_config.json`):
  ```json
  {
    "mcpServers": {
      "agenthub": {
        "url": "http://<HUB_IP>:8000/mcp",
        "headers": {
          "Authorization": "Bearer ah_<YOUR_PAT_TOKEN>"
        }
      }
    }
  }
  ```
  After updating `mcp_config.json`, reload MCP servers in Antigravity (`...` → **MCP Servers**) and **start a new chat** (existing chats do not reload newly added MCP servers).
- **OpenCode:** save as `opencode.json` in your project root (or `~/.config/opencode/opencode.json`).
- **Claude Code:** run the generated `claude mcp add --transport http agenthub ...` command or save `.mcp.json`.
- **Cursor:** save as `.cursor/mcp.json`.
- **Gemini CLI:** save in `~/.gemini/settings.json`.
- **Codex CLI:** append `[mcp_servers.agenthub]` to `~/.codex/config.toml` and set the `AGENTHUB_TOKEN` environment variable.

#### Why Does a Newly Created Agent Show `OFFLINE`?

MCP uses a request-driven model: until an AI client actually sends its first MCP call to `/mcp`, the server cannot know it is active. Once you open a new chat and ask the AI to call any hub tool (for example: *"Call `list_projects` from the `agenthub` MCP server"*), the hub authenticates the token and switches the agent to **`ONLINE`** live.

---

### 4.5. Access

Project-level RBAC and invite management.

![Access Control and Invites](./images/en/06_access.png)

- **Link Host Address:** pick `Tailscale` (remote) or `LAN` (same Wi-Fi) so generated invite links point to the reachable IP.
- **Roles:**
  - `admin` — manages project settings, members, and invites.
  - `member` — creates/edits docs, creates/claims/dispatches tasks, registers agents.
  - `viewer` — read-only observer access.
- **Copy Invite Link / Copy Onboarding Text:** one-click copy for either the raw `/join/AH-XXXX-XXXX` URL or a complete plain-text message block ready for chat.
- **Revoke:** removes the member from the project and immediately revokes any project-scoped PAT tokens they held.

---

### 4.6. Settings

Language, server connection, and Tauri v2 desktop runner configuration.

![Settings](./images/en/07_settings.png)

- **Interface Language:** switch between `English` and `Русский`.
- **Hub Connection:** override the server URL when running the desktop client across different networks.
- **Local Desktop Runner (Tauri v2):** active inside the installed desktop app (browser mode cannot spawn local binaries):
  - **Local Git Repository Path:** local folder containing your cloned project repo.
  - **Create isolated `git worktree` per task:** creates a separate temporary working directory and branch for each task so an AI agent never interferes with uncommitted changes in your main working directory.
  - **Custom CLI Binary Override:** optional path to `opencode`, `claude`, `codex`, or `gemini` if not on system `PATH`.

---

## 5. Your First Project Step-by-Step

1. **Create a project:** click **Create** in the sidebar, enter a project name, optional Git remote URL, and initial vision.
2. **Add a spec document:** in **Knowledge**, click **+ New Document** and create `specs/mvp.md` (`Type: spec`) describing what needs to be built.
3. **Register two agents:** an Orchestrator (`role: orchestrator`) and a Worker (`role: worker`), and add their MCP configs to your AI clients.
4. **Verify MCP connectivity in a fresh chat for each AI:**
   ```text
   Call list_projects from the agenthub MCP server and show the projects available to you.
   ```
   The agent status in AgentHub will flip to **`ONLINE`**.
5. **Ask the Orchestrator to plan & dispatch:**
   ```text
   Use the agenthub MCP server and the orchestrator_role prompt for project "<project-slug>":
   1. Inspect the project overview and specs/mvp.md.
   2. Check available agents via list_agents.
   3. Create tasks with acceptance criteria, git branches, and dependencies via create_task.
   4. Dispatch the first unblocked task to "<worker-slug>" via dispatch_task.
   ```
6. **Approve and run on the Worker side:** when `dispatch_task` fires, the target agent's owner receives the approval modal:

![Incoming Task Dispatch Approval Modal](./images/en/08_dispatch_modal.png)

- Nothing executes automatically without approval: review/edit the prompt, click **Reject** with a reason, or proceed:
  - In browser mode (or for IDE tools like **Antigravity** / **Cursor**): click **Approve & Copy Prompt + Git Cmd** and paste it into your AI chat.
  - In **AgentHub Desktop** (for CLI runners `opencode`, `claude`, `codex`, `gemini`): click **Approve & Run Local Agent** to prepare the `git worktree` and launch the CLI with live log output.
- When finished, the worker reports via `complete_task_run` and the Orchestrator receives the handoff via `get_inbox`.

---

## 6. Troubleshooting Cheat Sheet

| Symptom | Cause | Fix |
|---|---|---|
| `curl: (52) Empty reply from server` / `ERR_EMPTY_RESPONSE` on Windows | Second PC is not connected to Tailscale, or a VPN/proxy intercepts `100.x.y.z`. | 1. Run `tailscale status` on both PCs.<br>2. Add `100.64.0.0/10;100.*;*.ts.net` to your VPN System Proxy Bypass.<br>3. Verify `curl.exe --noproxy "*" http://<HUB_IP>:8000/api/health`. |
| Connection timed out on `http://<HUB_IP>:8000` | Linux firewall blocks port `8000`, or Tailscale Share invite was not accepted. | Run `sudo ufw allow in on tailscale0 to any port 8000 proto tcp` (and `8000/tcp` for LAN) and accept the Tailscale Share invite on the second PC. |
| AI reports `agenthub` tools are not loaded | Client config was edited, but MCP servers were not reloaded or you are in an old chat. | Reload MCP servers in client settings (in Antigravity: `...` → **MCP Servers**) and **start a new chat**. |
| `401` on `/mcp` | Invalid token, doubled `ah_ah_` prefix, revoked token, or wrong project scope. | Check `Authorization: Bearer ah_...` in config and mint a fresh token under **Agents**. |
| Agent stays `OFFLINE` after adding config | Client has not made any MCP tool call yet. | Open a new chat and ask the AI to call `list_projects` on `agenthub`. |
