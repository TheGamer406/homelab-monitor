"""Identidad, roles, CSRF y registro de auditoría del hub.

Identidad: `tailscale serve` añade las cabeceras Tailscale-User-Login / -Name a cada
petición que viene de un usuario del tailnet (y descarta las que mande el cliente).
El hub escucha solo en 127.0.0.1, así que esas cabeceras solo pueden venir de
tailscale serve o de un proceso local del propio servidor.

Además se puede entrar con un usuario del servidor (ver access.py y config/access.yml).
Admins por Tailscale = ADMINS (logins separados por coma) o, si no se define, el dueño de
este nodo. AUTH=none desactiva todo esto (todos admin): solo para redes de confianza.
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

import access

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
    """Quién hace la petición y con qué permisos (perms=None -> sin acceso)."""
    if AUTH == "none":
        return {"login": "local", "name": "Administrador", "method": "none", "perms": access.ADMIN()}
    # 1) sesión iniciada con un usuario del servidor
    user = access.session_user(request.cookies.get(access.COOKIE))
    if user:
        p = access.user_perms(user)
        if p:
            u = access.system_user(user) or {}
            return {"login": user, "name": u.get("gecos") or user, "method": "system", "perms": p}
    # 2) identidad de Tailscale (la pone tailscale serve)
    login = (request.headers.get("tailscale-user-login") or "").strip()
    name = (request.headers.get("tailscale-user-name") or "").strip() or login
    if login:
        if login.lower() in admins():
            return {"login": login, "name": name, "method": "tailscale", "perms": access.ADMIN()}
        ts = {k.lower(): v for k, v in (access.config.get().get("tailscale") or {}).items()}
        if login.lower() in ts:
            p = access.perms_from(ts[login.lower()], login)
            if p:
                return {"login": login, "name": name, "method": "tailscale", "perms": p}
    # 3) anónimo: lo que diga access.yml (por defecto, nada)
    anon = access.config.get().get("anonymous", "none")
    p = None if anon in (None, "none", False) else access.perms_from(anon, "anonymous")
    return {"login": login or None, "name": name or None, "method": "anonymous", "perms": p}


def need(cap: str | None = None):
    """Dependencia de FastAPI: exige acceso (y, si se indica, ese permiso de gestión)."""
    def dep(request: Request) -> dict:
        who = identity(request)
        p = who["perms"]
        if p is None:
            raise HTTPException(401, "Inicia sesión para continuar")
        if cap == "any-manage" and not p.manage:
            raise HTTPException(403, "No tienes permisos de gestión")
        if cap and cap != "any-manage" and cap not in p.manage:
            raise HTTPException(403, f"No tienes permiso para esto ({cap})")
        # CSRF: un formulario de otra web no puede añadir cabeceras propias sin CORS (que no damos)
        if request.method not in ("GET", "HEAD", "OPTIONS") and request.headers.get(CSRF_HEADER) != "1":
            raise HTTPException(403, "Falta la cabecera anti-CSRF")
        return who
    return dep


def public_who(who: dict) -> dict:
    p = who["perms"]
    return {"login": who["login"], "name": who["name"], "method": who["method"],
            "perms": p.to_json() if p else None}


# ------------------------------------------------------------------ audit
_lock = threading.Lock()


def audit(actor: dict, node: str, action: str, params: dict | None, status: int, detail: str | None = None) -> None:
    entry = {
        "t": round(time.time(), 3),
        "actor": actor.get("login") or "?",
        "via": actor.get("method"),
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
