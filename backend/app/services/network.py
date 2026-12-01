from __future__ import annotations

import ipaddress
import socket
import subprocess
from dataclasses import dataclass


@dataclass(frozen=True)
class NetworkAddress:
    ip: str
    kind: str  # "tailscale" | "lan" | "other"
    label: str


def _classify_ipv4(ip_str: str) -> str:
    ip = ipaddress.IPv4Address(ip_str)
    if ip in ipaddress.IPv4Network("100.64.0.0/10"):
        return "tailscale"
    if ip.is_private:
        return "lan"
    return "other"


def detect_network_addresses(port: int = 8000) -> dict:
    ips: set[str] = set()

    # Try parsing `ip -4 -o addr show` on Linux without extra dependencies
    try:
        out = subprocess.check_output(
            ["ip", "-4", "-o", "addr", "show"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=2.0,
        )
        for line in out.splitlines():
            parts = line.split()
            if "inet" in parts:
                idx = parts.index("inet")
                if idx + 1 < len(parts):
                    addr = parts[idx + 1].split("/")[0]
                    if not addr.startswith("127."):
                        ips.add(addr)
    except Exception:
        pass

    # Fallback via socket hostname resolution
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            addr = info[4][0]
            if not addr.startswith("127."):
                ips.add(addr)
    except Exception:
        hostname = "localhost"

    classified: list[dict] = []
    for addr in sorted(ips):
        try:
            kind = _classify_ipv4(addr)
            # Ignore docker bridge subnets 172.17-31 if nicer LAN/Tailscale exist, still keep labeled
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
        except ValueError:
            continue

    # Order: tailscale first, then 192.168/10 LAN, then rest
    def sort_key(item: dict) -> tuple[int, int, str]:
        kind_rank = {"tailscale": 0, "lan": 1, "other": 2}[item["kind"]]
        docker_penalty = 1 if item["ip"].startswith("172.") else 0
        return (kind_rank, docker_penalty, item["ip"])

    classified.sort(key=sort_key)

    return {
        "hostname": socket.gethostname(),
        "port": port,
        "addresses": classified,
    }
