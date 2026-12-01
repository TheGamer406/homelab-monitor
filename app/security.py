"""Identidad, roles, CSRF y registro de auditoría del hub.

Identidad: `tailscale serve` añade las cabeceras Tailscale-User-Login / -Name a cada
petición que viene de un usuario del tailnet (y descarta las que mande el cliente).
El hub escucha solo en 127.0.0.1, así que esas cabeceras solo pueden venir de
tailscale serve o de un proceso local del propio servidor.

Roles:
  admin  -> puede usar la gestión (acciones, archivos, firewall...)
  viewer -> solo el monitor
Admins = ADMINS (logins separados por coma) o, si no se define, el dueño de este nodo
en Tailscale. AUTH=none desactiva todo esto (todos admin): solo para redes de confianza.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from pathlib import Path

import httpx
from fastapi import HTTPException, Request

log = logging.getLogger("security")

AUTH = os.environ.get("AUTH", "tailscale").lower()
ADMINS_ENV = {x.strip().lower() for x in os.environ.get("ADMINS", "").split(",") if x.strip()}
TAILSCALE_SOCK = os.environ.get("TAILSCALE_SOCK", "/var/run/tailscale/tailscaled.sock")
AUDIT_FILE = Path(os.environ.get("AUDIT_FILE", "/data/audit.jsonl"))
AUDIT_MAX_BYTES = 5 * 1024 * 1024
CSRF_HEADER = "x-homelab"

_owner: tuple[float, str | None] = (0.0, None)


def tailnet_owner() -> str | None:
    """Login del dueño de este nodo en Tailscale (cacheado 5 min)."""
    global _owner
    if time.time() - _owner[0] < 300:
        return _owner[1]
    login = None
    try:
        with httpx.Client(transport=httpx.HTTPTransport(uds=TAILSCALE_SOCK), timeout=4) as c:
            d = c.get("http://local-tailscaled.sock/localapi/v0/status",
                      headers={"Host": "local-tailscaled.sock"}).json()
        uid = (d.get("Self") or {}).get("UserID")
        login = ((d.get("User") or {}).get(str(uid)) or {}).get("LoginName")
    except Exception as e:  # noqa: BLE001
        log.debug("no se pudo leer el dueño del tailnet: %s", e)
    _owner = (time.time(), login.lower() if login else None)
    return _owner[1]


def admins() -> set[str]:
    if ADMINS_ENV:
        return ADMINS_ENV
    o = tailnet_owner()
    return {o} if o else set()


def identity(request: Request) -> dict:
    if AUTH == "none":
        return {"login": "local", "name": "Administrador", "role": "admin"}
    login = (request.headers.get("tailscale-user-login") or "").strip()
    name = (request.headers.get("tailscale-user-name") or "").strip()
    role = "admin" if login and login.lower() in admins() else "viewer"
    return {"login": login or None, "name": name or login or None, "role": role}


def require_admin(request: Request) -> dict:
    who = identity(request)
    if who["role"] != "admin":
        raise HTTPException(403, "Necesitas ser administrador para esto")
    # CSRF: un formulario de otra web no puede añadir cabeceras propias sin CORS (que no damos)
    if request.method not in ("GET", "HEAD", "OPTIONS") and request.headers.get(CSRF_HEADER) != "1":
        raise HTTPException(403, "Falta la cabecera anti-CSRF")
    return who


# ------------------------------------------------------------------ audit
_lock = threading.Lock()


def audit(actor: dict, node: str, action: str, params: dict | None, status: int, detail: str | None = None) -> None:
    entry = {
        "t": round(time.time(), 3),
        "actor": actor.get("login") or "?",
        "node": node,
        "action": action,
        "params": params or {},
        "ok": 200 <= status < 300,
        "status": status,
        "detail": (detail or "")[:500] or None,
    }
    try:
        with _lock:
            AUDIT_FILE.parent.mkdir(parents=True, exist_ok=True)
            if AUDIT_FILE.exists() and AUDIT_FILE.stat().st_size > AUDIT_MAX_BYTES:
                AUDIT_FILE.replace(AUDIT_FILE.with_suffix(".jsonl.1"))
            with AUDIT_FILE.open("a") as f:
                f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except OSError as e:
        log.error("no se pudo escribir el registro de auditoría: %s", e)
    log.info("audit %s %s %s %s -> %s", entry["actor"], node, action, params, status)


def read_audit(limit: int = 300) -> list[dict]:
    if not AUDIT_FILE.exists():
        return []
    with _lock:
        lines = AUDIT_FILE.read_text().splitlines()[-limit:]
    out = []
    for line in reversed(lines):
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out
