<div align="center">

![AgentHub Banner](docs/banner.png)

[English](README.md) | **Русский**

</div>

# AgentHub

Self-hosted командный хаб координации для ИИ-агентов разработки. Объединяет личные подписки (**Antigravity**, **Claude Code**, **Cursor**, **Gemini CLI**, **Codex CLI**) и инструменты с API-ключами (**OpenCode**, **Aider**, **Cline**) вокруг общих проектов, базы знаний и задач через **MCP (Streamable HTTP)**.

- **[Полное руководство пользователя и команды (Русский)](docs/GUIDE_RU.md)** — подробный гайд со скриншотами простыми словами (встроенный сервер в 1 клик на Windows и Linux, Tailscale + совместимость с обычным VPN, обновления из приложения, все вкладки и настройки, подключение MCP, первый проект)
- **[Full User & Team Guide (English)](docs/GUIDE_EN.md)** — English documentation with screenshots
- **[Скачать десктопные установщики (Releases)](https://github.com/Liedety/agenthub/releases)** — Windows (`.exe`, `.msi`) и Linux (`.AppImage`, `.deb`) со встроенным сервером и автообновлением

![Обзор AgentHub](docs/images/ru/02_overview.png)

---

## Основные возможности

- **Встроенный сервер в 1 клик (Windows и Linux):** запускайте полноценный сервер AgentHub прямо внутри десктопного приложения **AgentHub Desktop** на порту `:8000` (`0.0.0.0`) — без Docker, PostgreSQL и терминала. Сразу готов для работы по **Tailscale** и Wi-Fi/LAN.
- **Удобное обновление из приложения:** проверяет свежие релизы на GitHub (`Liedety/agenthub`) и обновляется внутри интерфейса (самозаменяющийся Linux `.AppImage` с перезапуском в 1 клик или автозапуск установщика на Windows).
- **MCP-сервер (`/mcp`, Streamable HTTP):** 22 инструмента (`wait_for_task`, `get_agent_brief`, `create_project`, `update_project`, `delete_task`, база знаний, DAG-задачи, чат), ресурсы `agenthub://` и ролевые промпты (`orchestrator_role`, `worker_role`, `reviewer_role`) с авторизацией по PAT-токенам (`ah_...`), обновлением токена и тестом подключения в 1 клик.
- **Гибридная база знаний:** Markdown-документы (`idea`, `architecture`, `spec`, `adr`, `note`, `runbook`) с оптимистичной блокировкой по версии, историей правок и гибридным поиском (встроенный SQLite-движок в десктопе или PostgreSQL `pgvector` + `FastEmbed` + `tsvector` в Docker).
- **Оркестрация задач (DAG):** граф зависимостей с авторазблокировкой, атомарный захват задач, привязка к Git-веткам/PR и назначение задач (`dispatch_task`) по WebSocket.
- **Запуск с подтверждением человека:** Оркестратор ставит задачи, а разработчик подтверждает запуск в интерфейсе — **AgentHub Desktop** создаёт изолированный `git worktree` и запускает CLI (`opencode`, `claude`, `codex`, `gemini`), либо копирует промпт и Git-команду для IDE (Antigravity, Cursor).
- **Закрытый доступ по инвайтам:** ролевая модель (`admin`, `member`, `viewer`), одноразовые и временные коды (`AH-XXXX-XXXX`), автоопределение Tailscale и LAN IP.

---

## Быстрый старт

### Вариант А: Встроенный сервер прямо в приложении (Рекомендуется, Windows и Linux)

Ни Docker, ни PostgreSQL, ни настройка терминала не требуются:

1. Скачайте приложение для своей ОС со страницы **[Releases](https://github.com/Liedety/agenthub/releases)**:
   - **Windows:** `AgentHub_0.2.2_x64-setup.exe` или `.msi`
   - **Linux:** `AgentHub_0.2.2_amd64.AppImage` (`chmod +x` и запуск) или `.deb`
2. Откройте **AgentHub**, выберите вкладку **Создать сервер на этом ПК** на экране входа (или **Настройки -> Встроенный сервер Hub**) и нажмите **Запустить сервер**.
3. Создайте первый аккаунт администратора прямо в этом же окне.
4. Скопируйте автоматически найденный **Tailscale** (`http://100.x.y.z:8000`) или **LAN** адрес и выдайте инвайт коллегам (**Доступ -> Создать инвайт**).

### Вариант Б: Выделенный Linux-сервер / VPS (Docker Compose + PostgreSQL + pgvector)

Для круглосуточного headless-сервера с PostgreSQL + `pgvector` + `FastEmbed`:
```bash
git clone https://github.com/Liedety/agenthub.git
cd agenthub
./scripts/install-linux-host.sh
```
Либо Postgres в Docker + Uvicorn на хосте (`./scripts/start-hub.sh`). Откройте `http://127.0.0.1:8000`, переключите язык на `RU` в правом верхнем углу и создайте администратора.

---

## Сеть и удалённый доступ (Tailscale и LAN)

- **Удалённая команда (Tailscale):** установите Tailscale на компьютер с сервером (Windows или Linux) и на ПК участников. Если у коллеги другой аккаунт Google/GitHub, нажмите **Share...** на машине-сервере в консоли Tailscale. Откройте порт `8000/tcp` в фаерволе ОС и добавьте `100.64.0.0/10` в `DIRECT` / Bypass, если используете обычный VPN.
- **Один Wi-Fi (LAN):** откройте порт `8000/tcp` и отправьте `LAN` IP (`http://<LAN_IP>:8000`).
- **VPS с собственным VPN (опционально):** `docker compose --profile vpn up -d` запускает `wg-easy` (WireGuard).

Пошаговые инструкции для Windows, Linux и каждого VPN разобраны в **[docs/GUIDE_RU.md](docs/GUIDE_RU.md)** и **[docs/GUIDE_EN.md](docs/GUIDE_EN.md)**.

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

## Структура репозитория

```text
agenthub/
├── backend/              # Python 3.12, FastAPI, SQLAlchemy async (SQLite + PostgreSQL/pgvector), MCP v2
├── frontend/             # React 19, TypeScript, Tailwind CSS + Tauri v2 Desktop (встроенный сервер + обновления)
├── docs/                 # Руководства (GUIDE_RU.md, GUIDE_EN.md) и скриншоты интерфейса
├── packaging/arch/       # PKGBUILD для Arch Linux
├── scripts/              # Сборка PyInstaller-сайдкар сервера и MCP E2E тест
└── docker-compose.yml    # Опциональный сервер PostgreSQL 16 (pgvector), Hub и профиль wg-easy VPN
```
