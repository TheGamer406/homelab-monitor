"""Homelab Monitor: API + UI.

MODE=hub   -> recolecta el nodo local, consulta agentes remotos (config/nodes.yml) y sirve la UI.
MODE=agent -> solo recolecta y expone /api/agent/* protegido con AGENT_TOKEN.
"""
from __future__ import annotations

import asyncio
import hmac
import json
import logging
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
import yaml
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

import proxy
import security
from collector import Collector, summary

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))
log = logging.getLogger("monitor")
logging.getLogger("httpx").setLevel(logging.WARNING)

MODE = os.environ.get("MODE", "hub")
TOKEN = os.environ.get("AGENT_TOKEN", "")
NODES_FILE = Path(os.environ.get("NODES_FILE", "/config/nodes.yml"))
POLL = float(os.environ.get("REMOTE_POLL", "5"))
LOCAL_NAME = os.environ.get("NODE_NAME", "")
STATIC = Path(__file__).parent / "static"

collector = Collector()


class Remote:
    def __init__(self, cfg: dict):
        self.name = cfg["name"]
        self.id = cfg.get("id") or self.name.lower().replace(" ", "-")
        self.url = cfg["url"].rstrip("/")
        self.token = cfg.get("token") or TOKEN
        self.snapshot: dict = {}
        self.error: str | None = None
        self.last_ok = 0.0

    @property
    def headers(self):
        return {"Authorization": f"Bearer {self.token}"} if self.token else {}


remotes: dict[str, Remote] = {}


def load_nodes():
    remotes.clear()
    if not NODES_FILE.exists():
        return
    cfg = yaml.safe_load(NODES_FILE.read_text()) or {}
    for n in cfg.get("nodes") or []:
        try:
            r = Remote(n)
            remotes[r.id] = r
        except KeyError as e:
            log.warning("nodo mal configurado (%s): %s", e, n)
    log.info("nodos remotos: %s", list(remotes))


async def poll_remotes():
    async with httpx.AsyncClient(timeout=6) as client:
        while True:
            async def one(r: Remote):
                try:
                    resp = await client.get(f"{r.url}/api/agent/snapshot", headers=r.headers)
                    resp.raise_for_status()
                    r.snapshot, r.error, r.last_ok = resp.json(), None, time.time()
                except Exception as e:  # noqa: BLE001
                    r.error = str(e) or e.__class__.__name__
            await asyncio.gather(*(one(r) for r in list(remotes.values())))
            await asyncio.sleep(POLL)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    collector.start()
    task = None
    if MODE == "hub":
        load_nodes()
        task = asyncio.create_task(poll_remotes())
    yield
    if task:
        task.cancel()


app = FastAPI(title="Homelab Monitor", lifespan=lifespan, docs_url=None, redoc_url=None)


def require_token(request: Request):
    if not TOKEN:
        return
    auth = request.headers.get("authorization", "")
    if not hmac.compare_digest(auth, f"Bearer {TOKEN}"):
        raise HTTPException(401, "token inválido")


def local_snapshot() -> dict:
    s = collector.get_snapshot()
    if s and LOCAL_NAME:
        s = {**s, "system": {**s["system"], "hostname": LOCAL_NAME}}
    return s


@app.get("/api/health")
def health():
    return {"ok": True, "mode": MODE}


# ------------------------------------------------------------- agent API
@app.get("/api/agent/snapshot", dependencies=[Depends(require_token)])
def agent_snapshot():
    return local_snapshot()


@app.get("/api/agent/history", dependencies=[Depends(require_token)])
def agent_history(range: str = "1h"):  # noqa: A002
    return collector.get_history(range)


if MODE == "agent" and TOKEN:
    # Solo en agentes y solo con token: sin token cualquiera en la red podría pedir acciones.
    @app.api_route("/api/agent/x/{path:path}", methods=["GET", "POST"], dependencies=[Depends(require_token)])
    async def agent_exec(path: str, request: Request):
        """El hub reenvía aquí las acciones para este nodo; se pasan al ejecutor local."""
        return await proxy.forward(request, path, actor=request.headers.get("x-homelab-actor"))


# --------------------------------------------------------------- hub API
AUDITED_GETS = ("files/download",)
NOT_AUDITED = ("fw/preview",)  # solo calcula el comando, no cambia nada

if MODE == "hub":
    @app.get("/api/me")
    def me(request: Request):
        who = security.identity(request)
        return {**who, "auth": security.AUTH, "manage_local": proxy.executor_available()}

    @app.get("/api/audit")
    def audit_log(limit: int = 300, who: dict = Depends(security.require_admin)):
        return security.read_audit(min(max(limit, 1), 2000))

    @app.api_route("/api/nodes/{node_id}/x/{path:path}", methods=["GET", "POST"])
    async def node_exec(node_id: str, path: str, request: Request, who: dict = Depends(security.require_admin)):
        remote = None
        if node_id != "local":
            remote = remotes.get(node_id)
            if not remote:
                raise HTTPException(404, "nodo no encontrado")
        actor = who.get("login") or "?"
        audited = (request.method == "POST" and path not in NOT_AUDITED) or path in AUDITED_GETS
        if not audited:
            return await proxy.forward(request, path, remote, actor)
        params = dict(request.query_params)
        if request.method == "POST" and "json" in (request.headers.get("content-type") or ""):
            body = await request.body()
            try:
                params.update(json.loads(body or b"{}"))
            except ValueError:
                pass
            status, content, ctype = await proxy.call(request, path, remote, actor, body)
            detail = None
            if status >= 300:
                try:
                    detail = json.loads(content).get("detail")
                except (ValueError, AttributeError):
                    detail = content[:200].decode(errors="replace")
            security.audit(who, node_id, path, params, status, detail)
            return Response(content, status_code=status, media_type=ctype)
        # subidas y descargas: en streaming; se registra con el código de estado inicial
        resp = await proxy.forward(request, path, remote, actor)
        security.audit(who, node_id, path, params, resp.status_code)
        return resp

    @app.get("/api/nodes")
    def nodes():
        out = [{"id": "local", "name": LOCAL_NAME or collector.static["hostname"], "local": True,
                "online": True, "summary": summary(local_snapshot())}]
        for r in remotes.values():
            stale = time.time() - r.last_ok > max(POLL * 4, 20)
            out.append({"id": r.id, "name": r.name, "local": False, "url": r.url,
                        "online": bool(r.snapshot) and not stale, "error": r.error,
                        "last_ok": r.last_ok or None,
                        "summary": summary(r.snapshot) if r.snapshot else {}})
        return out

    @app.get("/api/nodes/{node_id}/snapshot")
    def node_snapshot(node_id: str):
        if node_id == "local":
            return local_snapshot()
        r = remotes.get(node_id)
        if not r:
            raise HTTPException(404, "nodo no encontrado")
        if not r.snapshot:
            return JSONResponse({"error": r.error or "sin datos todavía"}, status_code=503)
        return r.snapshot

    @app.get("/api/nodes/{node_id}/history")
    async def node_history(node_id: str, range: str = "1h"):  # noqa: A002
        if node_id == "local":
            return collector.get_history(range)
        r = remotes.get(node_id)
        if not r:
            raise HTTPException(404, "nodo no encontrado")
        async with httpx.AsyncClient(timeout=10) as c:
            try:
                resp = await c.get(f"{r.url}/api/agent/history", params={"range": range}, headers=r.headers)
                resp.raise_for_status()
                return resp.json()
            except Exception as e:  # noqa: BLE001
                return JSONResponse({"error": str(e)}, status_code=502)

    @app.post("/api/reload", dependencies=[Depends(security.require_admin)])
    def reload_nodes():
        load_nodes()
        return {"nodes": list(remotes)}

    app.mount("/static", StaticFiles(directory=STATIC), name="static")

    @app.middleware("http")
    async def no_stale_assets(request: Request, call_next):
        # sin esto el navegador puede mezclar un app.js viejo con un index.html nuevo
        resp = await call_next(request)
        if request.url.path == "/" or request.url.path.startswith("/static/"):
            resp.headers["Cache-Control"] = "no-cache"
        return resp

    @app.get("/")
    def index():
        # versiona los assets con su fecha de modificación para forzar recarga tras actualizar
        html = (STATIC / "index.html").read_text()
        for name in ("app.js", "manage.js", "style.css"):
            v = int((STATIC / name).stat().st_mtime)
            html = html.replace(f"/static/{name}\"", f"/static/{name}?v={v}\"")
        return HTMLResponse(html)
