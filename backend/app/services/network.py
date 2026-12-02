from __future__ import annotations

import ipaddress
import os
import shutil
import socket
import subprocess
from dataclasses import dataclass

_FAKE_IP_NET = ipaddress.IPv4Network("198.18.0.0/15")
_TAILSCALE_NET = ipaddress.IPv4Network("100.64.0.0/10")
_SKIP_IFACE_PREFIXES = ("lo", "docker", "br-", "veth", "virbr", "Meta", "utun", "tun")


@dataclass(frozen=True)
class NetworkAddress:
    ip: str
    kind: str  # "tailscale" | "lan" | "other"
    label: str


def _is_usable_ipv4(ip_str: str) -> bool:
    try:
        ip = ipaddress.IPv4Address(ip_str)
    except ValueError:
        return False
    if ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_unspecified:
        return False
    if ip in _FAKE_IP_NET:
        return False
    return True


def _classify_ipv4(ip_str: str) -> str:
    ip = ipaddress.IPv4Address(ip_str)
    if ip in _TAILSCALE_NET:
        return "tailscale"
    if ip.is_private:
        return "lan"
    return "other"


def _find_tailscale_bin() -> str | None:
    found = shutil.which("tailscale")
    if found:
        return found
    if os.name == "nt":
        for candidate in (
            r"C:\Program Files\Tailscale\tailscale.exe",
            r"C:\Program Files (x86)\Tailscale\tailscale.exe",
        ):
            if os.path.isfile(candidate):
                return candidate
    return None


def _run_hidden(cmd: list[str], timeout: float = 2.0) -> str:
    kwargs: dict = {
        "stderr": subprocess.DEVNULL,
        "text": True,
        "timeout": timeout,
    }
    if os.name == "nt":
        kwargs["creationflags"] = 0x08000000  # CREATE_NO_WINDOW
    return subprocess.check_output(cmd, **kwargs)


def _detect_tailscale_ips() -> list[str]:
    ts_bin = _find_tailscale_bin()
    if not ts_bin:
        return []
    try:
        out = _run_hidden([ts_bin, "ip", "-4"], timeout=2.0)
        ips = []
        for line in out.splitlines():
            candidate = line.strip()
            if _is_usable_ipv4(candidate):
                ips.append(candidate)
        return ips
    except Exception:
        return []


def detect_network_addresses(port: int = 8000) -> dict:
    ips: set[str] = set()
    tailscale_ips = _detect_tailscale_ips()
    for ts_ip in tailscale_ips:
        ips.add(ts_ip)

    # Linux `ip -4 -o addr show` excluding virtual bridge/Clash interfaces
    if os.name != "nt":
        try:
            out = _run_hidden(["ip", "-4", "-o", "addr", "show"], timeout=2.0)
            for line in out.splitlines():
                parts = line.split()
                if len(parts) < 4:
                    continue
                iface = parts[1]
                if any(iface.startswith(pref) for pref in _SKIP_IFACE_PREFIXES) and not iface.startswith(
                    "tailscale"
                ):
                    continue
                if "inet" in parts:
                    idx = parts.index("inet")
                    if idx + 1 < len(parts):
                        addr = parts[idx + 1].split("/")[0]
                        if _is_usable_ipv4(addr):
                            ips.add(addr)
        except Exception:
            pass

    # Cross-platform socket hostname resolution + default route IP probe
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            addr = info[4][0]
            if _is_usable_ipv4(addr):
                ips.add(addr)
    except Exception:
        hostname = "localhost"

    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("1.1.1.1", 80))
            addr = s.getsockname()[0]
            if _is_usable_ipv4(addr):
                ips.add(addr)
    except Exception:
        pass

    classified: list[dict] = []
    for addr in sorted(ips):
        kind = _classify_ipv4(addr)
        label = "Tailscale" if kind == "tailscale" else ("LAN" if kind == "lan" else "Host")
        classified.append(
            {
                "ip": addr,
                "kind": kind,
                "label": label,
                "hub_url": f"http://{addr}:{port}",
                "mcp_url": f"http://{addr}:{port}/mcp",
            }
        )

    def sort_key(item: dict) -> tuple[int, int, str]:
        kind_rank = {"tailscale": 0, "lan": 1, "other": 2}[item["kind"]]
        docker_penalty = 1 if item["ip"].startswith("172.") else 0
        return (kind_rank, docker_penalty, item["ip"])

    classified.sort(key=sort_key)
    primary_ts = tailscale_ips[0] if tailscale_ips else next(
        (item["ip"] for item in classified if item["kind"] == "tailscale"), None
    )

    return {
        "hostname": hostname,
        "port": port,
        "tailscale_ip": primary_ts,
        "addresses": classified,
    }
