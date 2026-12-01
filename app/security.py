"""Identidad (sesión), permisos, CSRF y registro de auditoría del hub.

El login es obligatorio (ver access.py): sin una sesión válida no se ve nada. Tailscale es solo la
red privada por la que se llega al panel; ya no da acceso por sí mismo.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from pathlib import Path

from fastapi import HTTPException, Request

import access

log = logging.getLogger("security")

AUDIT_FILE = Path(os.environ.get("AUDIT_FILE", "/data/audit.jsonl"))
AUDIT_MAX_BYTES = 5 * 1024 * 1024
CSRF_HEADER = "x-homelab"


def identity(request: Request) -> dict:
    """Quién hace la petición. Sin sesión válida no hay acceso (perms=None)."""
    s = access.session_of(request.cookies.get(access.COOKIE))
    if s:
        who = access.principal(*s)
        if who:
            return who
    return {"login": None, "name": None, "method": None, "perms": None}


def need(cap: str | None = None):
    """Dependencia de FastAPI: exige sesión (y, si se indica, ese permiso de gestión)."""
    def dep(request: Request) -> dict:
        who = identity(request)
        p = who["perms"]
        if p is None:
            raise HTTPException(401, "Inicia sesión para continuar")
        if cap == "any-manage" and not (p.manage - {"audit", "users", "mail"}):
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
