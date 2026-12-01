<div align="center">

![AgentHub Banner](docs/banner.png)

[English](README.md) | **Русский**

</div>

# AgentHub

Self-hosted командный хаб координации для ИИ-агентов разработки. Объединяет личные подписки (**Antigravity**, **Claude Code**, **Cursor**, **Gemini CLI**, **Codex CLI**) и инструменты с API-ключами (**OpenCode**, **Aider**, **Cline**) вокруг общих проектов, базы знаний и задач через **MCP (Streamable HTTP)**.

- **[Полное руководство пользователя и команды (Русский)](docs/GUIDE_RU.md)** — подробный гайд со скриншотами простыми словами (локальная и удалённая сеть Tailscale, совместимость с обычным VPN, все вкладки и настройки, подключение MCP, первый проект)
- **[Full User & Team Guide (English)](docs/GUIDE_EN.md)** — English documentation with screenshots
- **[Скачать десктопные установщики (Releases)](https://github.com/Liedety/agenthub/releases)** — Windows (`.exe`, `.msi`) и Linux (`.AppImage`, `.deb`)

![Обзор AgentHub](docs/images/ru/02_overview.png)

---

## Основные возможности

- **MCP-сервер (`/mcp`, Streamable HTTP):** 17 инструментов, ресурсы `agenthub://` и ролевые промпты (`orchestrator_role`, `worker_role`, `reviewer_role`) с авторизацией по персональным PAT-токенам (`ah_...`).
- **Гибридная база знаний:** Markdown-документы (`idea`, `architecture`, `spec`, `adr`, `note`, `runbook`) с оптимистичной блокировкой по версии, историей правок и локальным мультиязычным семантическим + полнотекстовым поиском (`pgvector` + `tsvector`, RU + EN).
- **Оркестрация задач (DAG):** граф зависимостей с авторазблокировкой, атомарный захват задач (`FOR UPDATE SKIP LOCKED`), привязка к Git-веткам/PR и назначение задач (`dispatch_task`) по WebSocket.
- **Запуск с подтверждением человека:** Оркестратор ставит задачи, а разработчик подтверждает запуск в интерфейсе — **AgentHub Desktop** (Tauri v2) создаёт изолированный `git worktree` и запускает CLI (`opencode`, `claude`, `codex`, `gemini`), либо копирует промпт и Git-команду для IDE (Antigravity, Cursor).
- **Закрытый доступ по инвайтам:** ролевая модель в проектах (`admin`, `member`, `viewer`), одноразовые и временные коды (`AH-XXXX-XXXX`), генератор ссылок в 1 клик с автоопределением LAN и Tailscale IP.

---

## Быстрый старт на Linux

### Вариант А: Docker Compose (для сервера или VPS)
```bash
git clone https://github.com/Liedety/agenthub.git
cd agenthub
./scripts/install-linux-host.sh
```

### Вариант Б: Локальный запуск на хосте (Postgres в Docker + Uvicorn)
Требуются Docker, `uv`, `node` и `npm`:
```bash
git clone https://github.com/Liedety/agenthub.git
cd agenthub
./scripts/start-hub.sh
```

Откройте `http://127.0.0.1:8000` (язык интерфейса можно сразу переключить на русский в правом верхнем углу), создайте аккаунт администратора и первый проект.

---

## Сеть и удалённый доступ

- **Один Wi-Fi (LAN):** откройте порт `8000/tcp` и используйте автоматически определённый `LAN` IP (`http://<LAN_IP>:8000`).
- **Удалённая работа (Tailscale):** установите Tailscale на Linux-хост, откройте порт `8000/tcp` на `tailscale0` и поделитесь машиной через **Share...** (для чужих аккаунтов) или войдите под одним аккаунтом. Чтобы не выключать обычный VPN, добавьте подсеть `100.64.0.0/10` в `DIRECT` / Bypass.
- **VPS с собственным VPN (опционально):** `docker compose --profile vpn up -d` запускает `wg-easy` (WireGuard).

Пошаговые инструкции для каждого случая разобраны в **[docs/GUIDE_RU.md](docs/GUIDE_RU.md)**.

---

## Поддерживаемые MCP-клиенты

Вкладка **Агенты → Конфигурация MCP-клиента** генерирует готовые настройки в 1 клик:
- **Antigravity** (`~/.gemini/config/mcp_config.json`)
- **OpenCode** (`opencode.json`)
- **Claude Code** (`claude mcp add` / `.mcp.json`)
- **Cursor** (`.cursor/mcp.json`)
- **Gemini CLI** (`~/.gemini/settings.json`)
- **Codex CLI** (`~/.codex/config.toml`)

---

## Сборка десктопного клиента из исходников (Tauri v2)

Требуется Rust и системные пакеты WebKitGTK:
```bash
cd frontend
npm ci
npm run tauri build
```
Готовые установщики для Windows (`.exe`, `.msi`) и Linux (`.AppImage`, `.deb`) собираются автоматически через [.github/workflows/build-desktop.yml](.github/workflows/build-desktop.yml).

---

## Структура репозитория

```text
agenthub/
├── backend/              # Python 3.12, FastAPI, SQLAlchemy async, Alembic, MCP v2, FastEmbed
├── frontend/             # React 19, TypeScript, Tailwind CSS + Tauri v2 (src-tauri/)
├── docs/                 # Руководства (GUIDE_RU.md, GUIDE_EN.md) и скриншоты интерфейса
├── packaging/arch/       # PKGBUILD для Arch Linux
├── scripts/              # Скрипты запуска сервера и MCP E2E тест
└── docker-compose.yml    # PostgreSQL 16 (pgvector), Hub и опциональный профиль wg-easy VPN
```
