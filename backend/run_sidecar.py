from __future__ import annotations

import argparse
import os
import secrets
import sys
import threading
import time
from pathlib import Path


def _default_data_dir() -> Path:
    if sys.platform.startswith("win"):
        base = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        return Path(base) / "dev.agenthub.desktop" / "server-data"
    xdg = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(xdg) / "dev.agenthub.desktop" / "server-data"


def _load_or_create_jwt_secret(data_dir: Path) -> str:
    secret_file = data_dir / "jwt_secret"
    if secret_file.is_file():
        existing = secret_file.read_text(encoding="utf-8").strip()
        if len(existing) >= 32:
            return existing
    generated = secrets.token_hex(32)
    secret_file.write_text(generated, encoding="utf-8")
    if os.name == "posix":
        os.chmod(secret_file, 0o600)
    return generated


def main() -> None:
    parser = argparse.ArgumentParser(description="AgentHub embedded desktop server sidecar")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--data-dir", default=str(_default_data_dir()))
    parser.add_argument("--watch-stdin", action="store_true")
    args = parser.parse_args()

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True)
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(line_buffering=True)

    data_dir = Path(args.data_dir).expanduser().resolve()
    data_dir.mkdir(parents=True, exist_ok=True)

    jwt_secret = _load_or_create_jwt_secret(data_dir)
    db_path = (data_dir / "agenthub.db").resolve()

    os.environ["JWT_SECRET"] = jwt_secret
    os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{db_path.as_posix()}"
    os.environ.setdefault("EMBEDDING_PROVIDER", "hash")
    os.environ["HUB_HOST"] = args.host
    os.environ["HUB_PORT"] = str(args.port)

    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        meipass = Path(getattr(sys, "_MEIPASS"))
        os.environ.setdefault("FRONTEND_DIST_DIR", str(meipass / "frontend_dist"))

    # Import only after environment variables are populated
    import uvicorn
    from app.main import app

    print(
        f"[agenthub-server] Starting on {args.host}:{args.port} (db={db_path})",
        flush=True,
    )

    config = uvicorn.Config(
        app,
        host=args.host,
        port=args.port,
        log_level="info",
        access_log=False,
    )
    server = uvicorn.Server(config)

    if args.watch_stdin:
        def _watch_parent_stdin() -> None:
            try:
                while sys.stdin.buffer.read(1024):
                    pass
            except Exception:
                pass
            server.should_exit = True
            time.sleep(3.0)
            os._exit(0)

        t = threading.Thread(target=_watch_parent_stdin, daemon=True)
        t.start()

    server.run()


if __name__ == "__main__":
    main()
