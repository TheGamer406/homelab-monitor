"""Ejecutor de acciones de gestión.

Corre en su propio contenedor (privilegiado, sin red) y escucha solo en un socket unix que
comparte con el hub/agente. No sabe nada de usuarios: confía en que quien le habla ya
comprobó permisos y dejó registro. Por eso solo expone operaciones concretas y validadas.
"""
from __future__ import annotations

import contextvars
import json
import logging
import os

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

from . import host

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))
log = logging.getLogger("executor")

app = FastAPI(title="Homelab executor", docs_url=None, redoc_url=None, openapi_url=None)
MODULES: list[str] = []
# Carpetas a las que el hub limita a la persona que pide esta acción (None = todas las permitidas)
USER_ROOTS: contextvars.ContextVar[list[str] | None] = contextvars.ContextVar("user_roots", default=None)


@app.exception_handler(host.HostError)
async def host_error(_req: Request, exc: host.HostError):
    return JSONResponse({"detail": str(exc)}, status_code=500)


@app.middleware("http")
async def log_actor(request: Request, call_next):
    roots = None
    if raw := request.headers.get("x-homelab-roots"):
        try:
            roots = [str(x) for x in json.loads(raw)] or None
        except ValueError:
            return JSONResponse({"detail": "Cabecera de carpetas no válida"}, status_code=400)
    token = USER_ROOTS.set(roots)
    try:
        resp = await call_next(request)
    finally:
        USER_ROOTS.reset(token)
    if request.method != "GET":
        log.info("%s %s actor=%s -> %s", request.method, request.url.path,
                 request.headers.get("x-homelab-actor", "?"), resp.status_code)
    return resp


# Súbelo cuando el ejecutor gane operaciones nuevas: el panel avisa si el que corre es más viejo.
API_VERSION = 4   # 2 = editor de archivos (files/read, files/write) · 3 = Minecraft (mc/...) · 4 = IA (ai/...)


@app.get("/x/ping")
def ping():
    return {"ok": True, "host": host.can_enter_host(), "modules": MODULES, "api": API_VERSION}


def bad(msg: str, code: int = 400):
    raise HTTPException(code, msg)


def register(name: str, router) -> None:
    app.include_router(router, prefix=f"/x/{name}")
    MODULES.append(name)
