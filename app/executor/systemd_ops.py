"""Servicios systemd del host (vía nsenter + systemctl/journalctl del host)."""
from __future__ import annotations

import fnmatch
import json
import os
import re

from fastapi import APIRouter
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from . import host
from .app import bad

router = APIRouter()
UNIT_RE = re.compile(r"^[A-Za-z0-9@._:\\-]{1,200}\.service$")
OPS = {"start", "stop", "restart", "reload", "enable", "disable"}
# Ninguna acción: cortarían el acceso al panel o al servidor, o romperían el sistema.
NO_TOUCH = ["dbus.service", "dbus-broker.service", "systemd-*", "tailscaled.service", "docker.service",
            "containerd.service", "user@*.service", "getty@*.service", "polkit.service"]
# Se pueden reiniciar pero no parar/deshabilitar (perderías el acceso o la red).
NO_STOP = ["ssh.service", "sshd.service", "networking.service", "NetworkManager.service",
           "ufw.service", "netplan-*.service"]
NO_TOUCH += [x.strip() for x in os.environ.get("PROTECTED_SERVICES", "").split(",") if x.strip()]


def _match(unit: str, pats: list[str]) -> bool:
    return any(fnmatch.fnmatch(unit, p) for p in pats)


def protection(unit: str) -> str | None:
    if _match(unit, NO_TOUCH):
        return "all"
    if _match(unit, NO_STOP):
        return "stop"
    return None


def check_unit(unit: str) -> str:
    if not unit.endswith(".service"):
        unit += ".service"
    if not UNIT_RE.match(unit):
        bad("Nombre de servicio no válido")
    return unit


def parse_list(units_json: str, files_json: str) -> list[dict]:
    units = {u["unit"]: u for u in json.loads(units_json or "[]")}
    states = {f["unit_file"]: f["state"] for f in json.loads(files_json or "[]")}
    out = []
    for name in sorted(set(units) | {k for k in states if "@" not in k}):
        u = units.get(name, {})
        out.append({
            "unit": name, "load": u.get("load", "not-loaded"), "active": u.get("active", "inactive"),
            "sub": u.get("sub", "dead"), "description": u.get("description", ""),
            "enabled": states.get(name, "static" if u else None), "protected": protection(name),
        })
    return out


def parse_show(text: str) -> dict:
    d = {}
    for line in text.splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            d[k] = v
    return d


@router.get("/list")
def list_services():
    units = host.run(["systemctl", "list-units", "--type=service", "--all", "--no-pager", "--output=json"])
    files = host.run(["systemctl", "list-unit-files", "--type=service", "--no-pager", "--output=json"])
    return {"services": parse_list(units, files)}


SHOW_PROPS = ["Id", "Description", "LoadState", "ActiveState", "SubState", "UnitFileState", "MainPID",
              "ActiveEnterTimestamp", "MemoryCurrent", "CPUUsageNSec", "NRestarts", "FragmentPath",
              "ExecMainStatus", "Result", "User"]


@router.get("/status")
def status(unit: str):
    unit = check_unit(unit)
    d = parse_show(host.run(["systemctl", "show", unit, "--no-pager", "-p", ",".join(SHOW_PROPS)]))
    d["protected"] = protection(unit)
    return d


@router.get("/logs", response_class=PlainTextResponse)
def logs(unit: str, lines: int = 300):
    unit = check_unit(unit)
    lines = min(max(lines, 10), 5000)
    return host.run(["journalctl", "-u", unit, "-n", str(lines), "--no-pager", "-o", "short-iso"], check=False)


class Action(BaseModel):
    unit: str
    op: str


@router.post("/action")
def action(a: Action):
    unit = check_unit(a.unit)
    if a.op not in OPS:
        bad(f"Operación no permitida: {a.op}")
    p = protection(unit)
    if p == "all":
        bad(f"{unit} está protegido: tocarlo podría dejarte sin acceso al servidor o al panel.", 409)
    if p == "stop" and a.op in ("stop", "disable"):
        bad(f"{unit} no se puede parar ni deshabilitar desde aquí (perderías el acceso). Sí puedes reiniciarlo.", 409)
    host.run(["systemctl", a.op, unit], timeout=60)
    return {"ok": True}
