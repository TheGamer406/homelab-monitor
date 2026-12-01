"""Firewall del host con ufw.

Barandillas: nunca se crea un DENY ni se borra un ALLOW que afecte a SSH, al puerto de
Tailscale (41641/udp) o a la interfaz tailscale0; así no te puedes quedar fuera.
Los comandos se construyen a partir de campos validados, nunca de texto libre.

Ojo: los puertos publicados por Docker NO pasan por las reglas de ufw (Docker mete sus
reglas antes). La UI lo indica; gestionarlos (cadena DOCKER-USER) está en el roadmap.
"""
from __future__ import annotations

import ipaddress
import re

from fastapi import APIRouter
from pydantic import BaseModel

from . import host
from .app import bad

router = APIRouter()
TS_PORT = 41641
RULE_RE = re.compile(
    r"^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)(?:\s+(IN|OUT|FWD))?\s+(.+?)\s*(?:#\s*(.*))?$")
COMMENT_RE = re.compile(r"[^A-Za-z0-9 _.:/()-]")


def parse_numbered(text: str) -> list[dict]:
    rules = []
    for line in text.splitlines():
        m = RULE_RE.match(line.rstrip())
        if not m:
            continue
        num, to, action, direction, frm, comment = m.groups()
        v6 = "(v6)" in to or "(v6)" in frm
        rules.append({
            "num": int(num), "to": to.replace(" (v6)", "").strip(), "action": action,
            "direction": direction or "IN", "from": frm.replace(" (v6)", "").strip(),
            "comment": (comment or "").strip() or None, "v6": v6, "raw": line.strip(),
        })
    return rules


def parse_verbose(text: str) -> dict:
    out = {"active": False, "defaults": {}, "logging": None}
    for line in text.splitlines():
        if line.startswith("Status:"):
            out["active"] = line.split(":", 1)[1].strip() == "active"
        elif line.startswith("Default:"):
            for part in line.split(":", 1)[1].split(","):
                m = re.match(r"\s*(\w+)\s+\((\w+)\)", part)
                if m:
                    out["defaults"][m.group(2)] = m.group(1)
        elif line.startswith("Logging:"):
            out["logging"] = line.split(":", 1)[1].strip()
    return out


def rule_ports(to: str) -> tuple[set[int] | None, str | None, str | None]:
    """'22/tcp' -> ({22}, 'tcp', None); 'Anywhere on tailscale0' -> (None, None, 'tailscale0')."""
    iface = None
    if " on " in to:
        to, iface = to.split(" on ", 1)
        iface = iface.strip()
    to = to.strip()
    if to.lower().startswith("anywhere"):
        return None, None, iface
    spec, _, proto = to.partition("/")
    ports: set[int] = set()
    for item in spec.split(","):
        if ":" in item:
            a, b = item.split(":", 1)
            if a.isdigit() and b.isdigit():
                ports.update(range(int(a), int(b) + 1))
        elif item.isdigit():
            ports.add(int(item))
    return (ports or None), (proto or None), iface


def ssh_ports() -> set[int]:
    ports = {22}
    try:
        for line in host.run(["ss", "-Hltnp"], check=False).splitlines():
            if "sshd" in line:
                m = re.search(r":(\d+)\s", line)
                if m:
                    ports.add(int(m.group(1)))
    except host.HostError:
        pass
    return ports


def is_lifeline(rule: dict, sshp: set[int]) -> bool:
    """¿Es una regla que mantiene tu acceso (SSH / Tailscale)?"""
    ports, proto, iface = rule_ports(rule["to"])
    if ports is None:
        # "todo lo que entre por tailscale0" sí es vital; "todo desde X" en otra interfaz no
        return iface == "tailscale0"
    return (bool(ports & sshp) and proto in (None, "tcp")) or (TS_PORT in ports and proto in (None, "udp"))


@router.get("/status")
def status():
    verbose = host.run(["ufw", "status", "verbose"], check=False)
    if "command not found" in verbose or "No such file" in verbose:
        bad("ufw no está instalado en este nodo", 404)
    info = parse_verbose(verbose)
    sshp = ssh_ports()
    rules = parse_numbered(host.run(["ufw", "status", "numbered"], check=False)) if info["active"] else []
    for r in rules:
        r["lifeline"] = is_lifeline(r, sshp)
    docker_user = [x for x in host.run(["iptables", "-S", "DOCKER-USER"], check=False).splitlines()
                   if x and not x.startswith("-N") and x.strip() != "-A DOCKER-USER -j RETURN"]
    return {**info, "rules": rules, "ssh_ports": sorted(sshp), "docker_user": docker_user}


class Rule(BaseModel):
    port: int
    proto: str = "tcp"          # tcp | udp | any
    source: str = "any"         # any | tailscale | cidr
    cidr: str | None = None
    action: str = "allow"       # allow | deny | limit
    comment: str | None = None


def build_rule(r: Rule) -> list[str]:
    if not 1 <= r.port <= 65535:
        bad("Puerto fuera de rango (1-65535)")
    if r.proto not in ("tcp", "udp", "any"):
        bad("Protocolo no válido")
    if r.action not in ("allow", "deny", "limit"):
        bad("Acción no válida")
    if r.action == "limit" and r.proto != "tcp":
        bad("'limit' solo funciona con TCP")
    cmd = ["ufw", r.action]
    if r.source == "any":
        cmd.append(f"{r.port}/{r.proto}" if r.proto != "any" else str(r.port))
    elif r.source in ("tailscale", "cidr"):
        if r.source == "tailscale":
            cmd += ["in", "on", "tailscale0"]
        else:
            try:
                net = ipaddress.ip_network((r.cidr or "").strip(), strict=False)
            except ValueError:
                bad("Red no válida (ejemplo: 192.168.1.0/24)")
            cmd += ["from", str(net)]
        cmd += ["to", "any", "port", str(r.port)]
        if r.proto != "any":
            cmd += ["proto", r.proto]
    else:
        bad("Origen no válido")
    comment = COMMENT_RE.sub("", (r.comment or "").strip())[:60]
    cmd += ["comment", f"homelab: {comment}" if comment else "homelab"]
    return cmd


@router.post("/preview")
def preview(r: Rule):
    return {"command": " ".join(build_rule(r))}


@router.post("/rule")
def add_rule(r: Rule):
    cmd = build_rule(r)
    sshp = ssh_ports()
    if r.action == "deny" and r.source != "tailscale" and (
            (r.port in sshp and r.proto in ("tcp", "any")) or (r.port == TS_PORT and r.proto in ("udp", "any"))):
        bad("Esa regla bloquearía SSH o Tailscale y podrías quedarte sin acceso. No se aplica.", 409)
    out = host.run(cmd, timeout=30)
    return {"ok": True, "command": " ".join(cmd), "output": out.strip()}


class Delete(BaseModel):
    num: int
    raw: str     # la línea que el usuario vio: si cambió (otra regla en ese número), no se borra


@router.post("/delete")
def delete_rule(d: Delete):
    rules = parse_numbered(host.run(["ufw", "status", "numbered"]))
    rule = next((x for x in rules if x["num"] == d.num), None)
    if not rule or rule["raw"] != d.raw.strip():
        bad("Las reglas cambiaron desde que las cargaste. Actualiza e inténtalo de nuevo.", 409)
    if rule["action"] in ("ALLOW", "LIMIT") and is_lifeline(rule, ssh_ports()):
        bad("Esa regla mantiene tu acceso por SSH o Tailscale. No se borra desde el panel.", 409)
    out = host.run(["ufw", "--force", "delete", str(d.num)], timeout=30)
    return {"ok": True, "output": out.strip()}
