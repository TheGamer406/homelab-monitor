"""Reenvío de acciones de gestión: hub -> ejecutor local (socket unix) o -> agente remoto.

Las rutas del ejecutor viven bajo /x/... y el agente las expone igual bajo /api/agent/x/...,
así que el hub solo tiene que elegir el destino y pasar la petición tal cual, con streaming
en ambos sentidos (subidas y descargas de archivos grandes).
"""
from __future__ import annotations

import os

import httpx
from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.background import BackgroundTask

EXEC_SOCK = os.environ.get("EXECUTOR_SOCK", "/run/homelab/executor.sock")
PASS_HEADERS = ("content-type", "content-disposition", "content-length")


def executor_available() -> bool:
    return os.path.exists(EXEC_SOCK)


def _client(remote) -> tuple[httpx.AsyncClient, str, dict]:
    timeout = httpx.Timeout(30, read=None, write=None)  # subidas/descargas sin límite
    if remote is None:
        return (httpx.AsyncClient(transport=httpx.AsyncHTTPTransport(uds=EXEC_SOCK), timeout=timeout),
                "http://executor/x", {})
    return httpx.AsyncClient(timeout=timeout), f"{remote.url}/api/agent/x", remote.headers


async def forward(request: Request, subpath: str, remote=None, actor: str | None = None,
                  body: bytes | None = None, extra: dict | None = None):
    """Devuelve una respuesta de FastAPI con lo que conteste el destino."""
    if remote is None and not executor_available():
        return JSONResponse({"detail": "El ejecutor no está activo en este nodo. "
                                       "Actívalo con: docker compose --profile manage up -d"}, status_code=503)
    client, base, headers = _client(remote)
    headers = dict(headers)
    if ct := request.headers.get("content-type"):
        headers["content-type"] = ct
    if cl := request.headers.get("content-length"):
        headers["content-length"] = cl
    if actor:
        headers["x-homelab-actor"] = actor
    headers.update(extra or {})
    content = body if body is not None else (request.stream() if request.method == "POST" else None)
    req = client.build_request(request.method, f"{base}/{subpath}", params=request.query_params,
                               headers=headers, content=content)
    try:
        resp = await client.send(req, stream=True)
    except httpx.HTTPError as e:
        await client.aclose()
        return JSONResponse({"detail": f"No se pudo contactar con el nodo: {e.__class__.__name__}"}, status_code=502)
    out_headers = {k: v for k, v in resp.headers.items() if k.lower() in PASS_HEADERS}

    async def close():
        await resp.aclose()
        await client.aclose()
    return StreamingResponse(resp.aiter_raw(), status_code=resp.status_code, headers=out_headers,
                             background=BackgroundTask(close))


async def call(request: Request, subpath: str, remote=None, actor: str | None = None,
               body: bytes | None = None, extra: dict | None = None) -> tuple[int, bytes, str]:
    """Igual que forward pero lee la respuesta entera (para acciones pequeñas que se auditan)."""
    resp = await forward(request, subpath, remote, actor, body, extra)
    if isinstance(resp, JSONResponse):
        return resp.status_code, resp.body, "application/json"
    chunks = [c async for c in resp.body_iterator]
    if resp.background:
        await resp.background()
    return resp.status_code, b"".join(chunks), resp.headers.get("content-type", "application/json")


async def executor_get(subpath: str, timeout: float = 8) -> dict | None:
    """GET interno del hub a su ejecutor local (para comprobaciones). None si no responde."""
    if not executor_available():
        return None
    try:
        async with httpx.AsyncClient(transport=httpx.AsyncHTTPTransport(uds=EXEC_SOCK), timeout=timeout) as c:
            r = await c.get(f"http://executor/x/{subpath}")
            return r.json() if r.status_code == 200 else None
    except (httpx.HTTPError, ValueError):
        return None
