#!/usr/bin/env python3
"""Build the standalone AgentHub server sidecar binary for Tauri v2 (Linux & Windows)."""
from __future__ import annotations

import argparse
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path


def _detect_target_triple() -> str:
    sys_name = platform.system().lower()
    machine = platform.machine().lower()
    is_arm = machine in {"arm64", "aarch64"}
    if sys_name == "windows":
        return "aarch64-pc-windows-msvc" if is_arm else "x86_64-pc-windows-msvc"
    if sys_name == "darwin":
        return "aarch64-apple-darwin" if is_arm else "x86_64-apple-darwin"
    return "aarch64-unknown-linux-gnu" if is_arm else "x86_64-unknown-linux-gnu"


def main() -> None:
    parser = argparse.ArgumentParser(description="Build AgentHub PyInstaller sidecar for Tauri")
    parser.add_argument("--target", default=_detect_target_triple())
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    backend_dir = repo_root / "backend"
    frontend_dist = repo_root / "frontend" / "dist"
    binaries_dir = repo_root / "frontend" / "src-tauri" / "binaries"

    if not (frontend_dist / "index.html").is_file():
        raise SystemExit(
            f"Missing built frontend at {frontend_dist}. Run `npm run build` in frontend/ first."
        )

    is_windows = "windows" in args.target
    exe_suffix = ".exe" if is_windows else ""
    dest_path = binaries_dir / f"agenthub-server-{args.target}{exe_suffix}"
    binaries_dir.mkdir(parents=True, exist_ok=True)

    work_dir = backend_dir / "build_pyinstaller"
    dist_dir = backend_dir / "dist_pyinstaller"
    spec_dir = backend_dir

    pyinstaller_args = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--onefile",
        "--noconfirm",
        "--clean",
        "--name",
        "agenthub-server",
        "--workpath",
        str(work_dir),
        "--distpath",
        str(dist_dir),
        "--specpath",
        str(spec_dir),
        "--paths",
        str(backend_dir),
        "--add-data",
        f"{frontend_dist}{os.pathsep}frontend_dist",
        "--collect-all",
        "argon2",
        "--collect-all",
        "_argon2_cffi_bindings",
        "--collect-submodules",
        "mcp.server",
        "--collect-submodules",
        "mcp.shared",
        "--collect-submodules",
        "mcp.types",
        "--collect-submodules",
        "anyio",
        "--collect-submodules",
        "pydantic",
        "--collect-submodules",
        "starlette",
        "--collect-submodules",
        "sse_starlette",
    ]

    hidden_imports = [
        "uvicorn.logging",
        "uvicorn.loops",
        "uvicorn.loops.auto",
        "uvicorn.protocols",
        "uvicorn.protocols.http",
        "uvicorn.protocols.http.auto",
        "uvicorn.protocols.http.h11_impl",
        "uvicorn.protocols.websockets",
        "uvicorn.protocols.websockets.auto",
        "uvicorn.protocols.websockets.websockets_impl",
        "uvicorn.lifespan",
        "uvicorn.lifespan.on",
        "websockets",
        "websockets.legacy",
        "websockets.legacy.server",
        "aiosqlite",
        "sqlite3",
        "sqlalchemy.dialects.sqlite",
        "sqlalchemy.dialects.sqlite.aiosqlite",
        "pydantic_settings",
        "multipart",
        "python_multipart",
        "email.mime.text",
    ]
    for mod in hidden_imports:
        pyinstaller_args.extend(["--hidden-import", mod])

    excludes = [
        "mcp.cli",
        "fastembed",
        "onnxruntime",
        "numpy",
        "scipy",
        "PIL",
        "torch",
        "tkinter",
        "pytest",
        "alembic",
        "asyncpg",
        "pgvector",
        "huggingface_hub",
        "tokenizers",
    ]
    for mod in excludes:
        pyinstaller_args.extend(["--exclude-module", mod])

    pyinstaller_args.append(str(backend_dir / "run_sidecar.py"))

    print(f"[build_sidecar] Building agenthub-server for {args.target}...")
    subprocess.run(pyinstaller_args, check=True)

    built_exe = dist_dir / f"agenthub-server{exe_suffix}"
    if not built_exe.is_file():
        raise SystemExit(f"Expected sidecar output not found: {built_exe}")

    shutil.copy2(built_exe, dest_path)
    if os.name == "posix":
        os.chmod(dest_path, 0o755)

    size_mb = dest_path.stat().st_size / (1024 * 1024)
    print(f"[build_sidecar] Sidecar ready: {dest_path} ({size_mb:.1f} MB)")

    shutil.rmtree(work_dir, ignore_errors=True)
    shutil.rmtree(dist_dir, ignore_errors=True)
    spec_file = spec_dir / "agenthub-server.spec"
    if spec_file.is_file():
        spec_file.unlink()


if __name__ == "__main__":
    main()
