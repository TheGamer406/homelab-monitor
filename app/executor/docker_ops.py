"""Acciones sobre contenedores Docker vía el socket de Docker."""
from __future__ import annotations

import os
import re

import httpx
from fastapi import APIRouter
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from .app import bad

router = APIRouter()
DOCKER_SOCK = os.environ.get("DOCKER_SOCK", "/var/run/docker.sock")
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")
OPS = {"start", "stop", "restart", "pause", "unpause"}
# Parar estos dejaría sin panel/ejecutor; reiniciarlos sí se permite.
PROTECTED = {x.strip() for x in os.environ.get(
    "PROTECTED_CONTAINERS", "homelab-monitor,homelab-executor,homelab-monitor-agent").split(",") if x.strip()}


def _docker() -> httpx.Client:
    if not os.path.exists(DOCKER_SOCK):
        bad("Docker no está disponible en este nodo", 503)
    return httpx.Client(transport=httpx.HTTPTransport(uds=DOCKER_SOCK), base_url="http://docker", timeout=60)


def _inspect(c: httpx.Client, name: str) -> dict:
    if not NAME_RE.match(name):
        bad("Nombre de contenedor no válido")
    r = c.get(f"/containers/{name}/json")
    if r.status_code == 404:
        bad(f"No existe el contenedor {name}", 404)
    r.raise_for_status()
    return r.json()


class Action(BaseModel):
    name: str
    op: str


@router.post("/action")
def action(a: Action):
    if a.op not in OPS:
        bad(f"Operación no permitida: {a.op}")
    if a.name in PROTECTED and a.op in ("stop", "pause"):
        bad(f"{a.name} es parte del panel: si lo paras pierdes el acceso. Puedes reiniciarlo.", 409)
    with _docker() as c:
        info = _inspect(c, a.name)
        r = c.post(f"/containers/{info['Id']}/{a.op}", params={"t": 15} if a.op in ("stop", "restart") else None)
        if r.status_code == 304:
            return {"ok": True, "note": "ya estaba en ese estado"}
        if r.status_code >= 400:
            bad(r.json().get("message", r.text), r.status_code)
    return {"ok": True}


def _demux(data: bytes) -> str:
    """Los logs sin TTY vienen en tramas: [stream(1) 0 0 0 tamaño(4)] + datos."""
    out, i = [], 0
    while i + 8 <= len(data):
        size = int.from_bytes(data[i + 4:i + 8], "big")
        out.append(data[i + 8:i + 8 + size])
        i += 8 + size
    return b"".join(out).decode("utf-8", "replace")


@router.get("/logs", response_class=PlainTextResponse)
def logs(name: str, tail: int = 300):
    tail = min(max(tail, 10), 5000)
    with _docker() as c:
        info = _inspect(c, name)
        r = c.get(f"/containers/{info['Id']}/logs",
                  params={"stdout": 1, "stderr": 1, "tail": tail, "timestamps": 1})
        r.raise_for_status()
        raw = r.content
    return raw.decode("utf-8", "replace") if info.get("Config", {}).get("Tty") else _demux(raw)
