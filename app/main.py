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
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import quote, urlencode

import httpx
import yaml
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles

import access
import mail
import minecraft
import project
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


async def alert_mail_loop():
    """Cada 30 s mira las alertas de todos los nodos y avisa por correo de las nuevas/resueltas."""
    await asyncio.sleep(20)
    while True:
        try:
            current: dict[str, dict[str, dict]] = {}
            snap = local_snapshot()
            if snap:
                current[LOCAL_NAME or collector.static["hostname"]] = {a["msg"]: a for a in snap.get("alerts", [])}
            for r in remotes.values():
                stale = time.time() - r.last_ok > max(POLL * 4, 20)
                alerts = {a["msg"]: a for a in (r.snapshot or {}).get("alerts", [])} if not stale else {}
                if stale and r.last_ok and mail.load_config().get("node_offline"):
                    alerts["offline"] = {"level": "crit", "msg": f"El nodo {r.name} no responde"}
                current[r.name] = alerts
            await mail.notifier.tick(current, os.environ.get("PUBLIC_URL") or None, security.audit)
        except Exception:  # noqa: BLE001
            log.exception("error en las alertas por correo")
        await asyncio.sleep(30)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    collector.start()
    tasks = []
    if MODE == "hub":
        load_nodes()
        tasks = [asyncio.create_task(poll_remotes()), asyncio.create_task(alert_mail_loop())]
    yield
    for t in tasks:
        t.cancel()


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
        extra = {k: v for k, v in request.headers.items() if k.lower() == "x-homelab-roots"}
        return await proxy.forward(request, path, actor=request.headers.get("x-homelab-actor"), extra=extra)


# --------------------------------------------------------------- hub API
AUDITED_GETS = ("files/download",)
NOT_AUDITED = ("fw/preview",)  # solo calcula el comando, no cambia nada
# prefijo de la acción -> permiso de gestión necesario
EXEC_CAPS = {"docker/": "containers", "files/": "files", "systemd/": "services", "fw/": "firewall", "mc/": "minecraft", "ai/": "ai"}

if MODE == "hub":
    def node_or_404(node_id: str, who: dict):
        if not who["perms"].node_ok(node_id):
            raise HTTPException(403, "No tienes acceso a este nodo")
        if node_id == "local":
            return None
        r = remotes.get(node_id)
        if not r:
            raise HTTPException(404, "nodo no encontrado")
        return r

    # ------------------------------------------------------------ sesión
    def client_ip(request: Request) -> str:
        return request.client.host if request.client else "?"

    def start_session(response: Response, request: Request, kind: str, name: str) -> None:
        token = access.new_session(kind, name, client_ip(request))
        response.set_cookie(access.COOKIE, token, max_age=access.SESSION_MAX, httponly=True, samesite="strict",
                            secure=request.url.scheme == "https", path="/")
        access.store.touch(kind, name)

    def public_url(request: Request) -> str:
        if url := os.environ.get("PUBLIC_URL"):
            return url.rstrip("/")
        proto = request.headers.get("x-forwarded-proto") or request.url.scheme
        host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc
        return f"{proto}://{host}"

    @app.get("/api/me")
    def me(request: Request):
        who = security.identity(request)
        return {**security.public_who(who), "github": access.github_enabled(),
                "manage_local": proxy.executor_available() if who["perms"] else None}

    @app.post("/api/login")
    def login(body: dict, request: Request, response: Response):
        if request.headers.get(security.CSRF_HEADER) != "1":
            raise HTTPException(403, "Falta la cabecera anti-CSRF")
        user = str(body.get("username") or "").strip().lower()[:64]
        pw = str(body.get("password") or "")
        ip = client_ip(request)
        wait = access.blocked_for(f"ip:{ip}", f"user:{user}")
        if wait:
            raise HTTPException(429, f"Demasiados intentos. Espera {max(wait // 60, 1)} min.")
        found = access.authenticate(user, pw)
        if not found:
            access.add_fail(f"ip:{ip}", f"user:{user}")
            security.audit({"login": user or "?", "method": "password"}, "-", "login", {"ip": ip}, 401,
                           "contraseña incorrecta o usuario sin acceso")
            raise HTTPException(401, "Usuario o contraseña incorrectos, o el usuario no tiene acceso al panel")
        access.clear_fails(f"ip:{ip}", f"user:{user}")
        start_session(response, request, *found)
        security.audit({"login": found[1], "method": found[0]}, "-", "login", {"ip": ip}, 200)
        return {"ok": True}

    @app.post("/api/logout")
    def logout(request: Request, response: Response):
        access.end_session(request.cookies.get(access.COOKIE))
        response.delete_cookie(access.COOKIE, path="/")
        return {"ok": True}

    @app.post("/api/me/password")
    def change_own_password(body: dict, request: Request, who: dict = Depends(security.need())):
        if who["method"] != "local":
            raise HTTPException(400, "Solo las cuentas locales del panel tienen contraseña propia")
        if not access.verify_password(str(body.get("current") or ""), (access.store.find("local", who["login"]) or {}).get("hash", "")):
            raise HTTPException(403, "La contraseña actual no es correcta")
        try:
            access.store.set_password(who["login"], str(body.get("new") or ""))
        except access.AccessError as e:
            raise HTTPException(400, str(e)) from e
        security.audit(who, "-", "access/own-password", {}, 200)
        return {"ok": True}

    # ------------------------------------------------------------ GitHub
    @app.get("/api/auth/github")
    def github_start(request: Request):
        if not access.github_enabled():
            raise HTTPException(404, "El acceso con GitHub no está configurado")
        state = secrets.token_urlsafe(24)
        url = ("https://github.com/login/oauth/authorize?" + urlencode({
            "client_id": os.environ["GITHUB_CLIENT_ID"], "state": state, "allow_signup": "false",
            "redirect_uri": f"{public_url(request)}/api/auth/github/callback"}))
        resp = RedirectResponse(url, status_code=302)
        # Lax: tiene que llegar en la vuelta desde github.com (navegación entre sitios)
        resp.set_cookie("hm_oauth", state, max_age=600, httponly=True, samesite="lax",
                        secure=request.url.scheme == "https", path="/api/auth/github")
        return resp

    @app.get("/api/auth/github/callback")
    async def github_callback(request: Request, code: str = "", state: str = ""):
        def fail(msg: str):
            security.audit({"login": "?", "method": "github"}, "-", "login", {"ip": client_ip(request)}, 401, msg)
            r = RedirectResponse("/?login_error=" + quote(msg), status_code=302)
            r.delete_cookie("hm_oauth", path="/api/auth/github")
            return r
        expected = request.cookies.get("hm_oauth")
        if not access.github_enabled() or not code or not expected or not hmac.compare_digest(state, expected):
            return fail("El inicio de sesión con GitHub caducó o no es válido. Inténtalo de nuevo.")
        try:
            async with httpx.AsyncClient(timeout=10) as c:
                t = await c.post("https://github.com/login/oauth/access_token", headers={"Accept": "application/json"},
                                 data={"client_id": os.environ["GITHUB_CLIENT_ID"],
                                       "client_secret": os.environ["GITHUB_CLIENT_SECRET"], "code": code,
                                       "redirect_uri": f"{public_url(request)}/api/auth/github/callback"})
                token = t.json().get("access_token")
                if not token:
                    return fail("GitHub no aceptó el inicio de sesión.")
                u = (await c.get("https://api.github.com/user", headers={
                    "Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"})).json()
        except (httpx.HTTPError, ValueError):
            return fail("No se pudo contactar con GitHub.")
        login_ = str(u.get("login") or "").lower()
        if not login_ or not access.github_account(login_, int(u.get("id") or 0)):
            return fail(f"La cuenta de GitHub «{login_ or '?'}» no tiene acceso a este panel.")
        resp = RedirectResponse("/", status_code=302)
        resp.delete_cookie("hm_oauth", path="/api/auth/github")
        start_session(resp, request, "github", login_)
        security.audit({"login": login_, "method": "github"}, "-", "login", {"ip": client_ip(request)}, 200)
        return resp

    # ------------------------------------------------- gestión de accesos
    def not_self(who: dict, kind: str, name: str, what: str) -> None:
        """Nadie puede quitarse a sí mismo el acceso de administrador (evita quedarse fuera)."""
        if who["method"] == kind and (who["login"] or "").lower() == name.lower():
            raise HTTPException(400, f"No puedes {what} tu propia cuenta. Pídeselo a otro administrador.")

    def access_call(who: dict, action: str, params: dict, fn):
        try:
            out = fn()
        except access.AccessError as e:
            security.audit(who, "-", action, params, 400, str(e))
            raise HTTPException(400, str(e)) from e
        security.audit(who, "-", action, params, 200)
        return out or {"ok": True}

    @app.get("/api/access")
    def access_list(request: Request, who: dict = Depends(security.need("users"))):
        users = [{"name": p[0], "gecos": p[4].split(",")[0]} for p in access._read("/etc/passwd")
                 if len(p) >= 7 and p[2].isdigit() and 1000 <= int(p[2]) < 60000]
        groups = [g[0] for g in access._read("/etc/group") if len(g) >= 3 and g[2].isdigit() and int(g[2]) >= 100]
        accounts = [{k: v for k, v in a.items() if k != "hash"} for a in access.store.accounts()]
        return {"accounts": accounts, "sessions": access.list_sessions(), "roles": list(access.ROLES),
                "view": access.VIEW, "manage": access.MANAGE, "nodes": ["local", *remotes],
                "linux_users": users, "linux_groups": groups, "github": access.github_enabled(),
                "github_callback": f"{public_url(request)}/api/auth/github/callback",
                "me": {"kind": who["method"], "name": who["login"]}}

    @app.post("/api/access/account")
    def access_upsert(body: dict, who: dict = Depends(security.need("users"))):
        params = {k: v for k, v in body.items() if k != "password"} | ({"password": "***"} if body.get("password") else {})
        try:
            p = access.perms_from(access.clean_perms(body.get("perms") or {}))
        except access.AccessError as e:
            raise HTTPException(400, str(e)) from e
        if who["perms"].is_admin and not (p and p.is_admin):
            not_self(who, str(body.get("kind")), str(body.get("name") or ""), "quitar permisos de administrador a")
        return access_call(who, "access/account", params, lambda: {"ok": True, "account": {
            k: v for k, v in access.store.upsert(str(body.get("kind")), str(body.get("name") or ""), body.get("perms") or {},
                                                 body.get("password") or None, body.get("display")).items() if k != "hash"}})

    @app.post("/api/access/password")
    def access_password(body: dict, who: dict = Depends(security.need("users"))):
        name = str(body.get("name") or "")
        def run():
            access.store.set_password(name, str(body.get("password") or ""))
            access.revoke_sessions(kind="local", user=name.lower())
        return access_call(who, "access/password", {"name": name}, run)

    @app.post("/api/access/disable")
    def access_disable(body: dict, who: dict = Depends(security.need("users"))):
        kind, name, off = str(body.get("kind")), str(body.get("name") or "").lower(), bool(body.get("disabled"))
        if off:
            not_self(who, kind, name, "desactivar")
        def run():
            access.store.set_disabled(kind, name, off)
            if off:
                access.revoke_sessions(kind=kind, user=name)
        return access_call(who, "access/disable", {"kind": kind, "name": name, "disabled": off}, run)

    @app.post("/api/access/delete")
    def access_delete(body: dict, who: dict = Depends(security.need("users"))):
        kind, name = str(body.get("kind")), str(body.get("name") or "").lower()
        not_self(who, kind, name, "borrar")
        def run():
            access.store.delete(kind, name)
            access.revoke_sessions(kind=kind, user=name)
        return access_call(who, "access/delete", {"kind": kind, "name": name}, run)

    @app.post("/api/access/revoke")
    def access_revoke(body: dict, who: dict = Depends(security.need("users"))):
        sid = str(body.get("id") or "")
        return access_call(who, "access/revoke", {"id": sid}, lambda: {"ok": True, "revoked": access.revoke_sessions(sid=sid)})

    @app.get("/api/audit")
    def audit_log(limit: int = 300, who: dict = Depends(security.need("audit"))):
        return security.read_audit(min(max(limit, 1), 2000))

    @app.api_route("/api/nodes/{node_id}/x/{path:path}", methods=["GET", "POST"])
    async def node_exec(node_id: str, path: str, request: Request, who: dict = Depends(security.need("any-manage"))):
        p = who["perms"]
        cap = next((c for pre, c in EXEC_CAPS.items() if path.startswith(pre)), None)
        if path != "ping" and (cap is None or cap not in p.manage):
            raise HTTPException(403, "No tienes permiso para esta acción")
        remote = node_or_404(node_id, who)
        actor = who.get("login") or "?"
        extra = {"x-homelab-roots": json.dumps(p.files)} if cap == "files" and p.files else {}
        audited = (request.method == "POST" and path not in NOT_AUDITED) or path in AUDITED_GETS
        if not audited:
            return await proxy.forward(request, path, remote, actor, extra=extra)
        params = dict(request.query_params)
        if request.method == "POST" and "json" in (request.headers.get("content-type") or ""):
            body = await request.body()
            try:
                params.update(json.loads(body or b"{}"))
            except ValueError:
                pass
            if "content" in params:  # el contenido de un archivo no va al registro, solo su tamaño
                params["content"] = f"<{len(str(params['content']))} caracteres>"
            status, content, ctype = await proxy.call(request, path, remote, actor, body, extra=extra)
            detail = None
            if status >= 300:
                try:
                    detail = json.loads(content).get("detail")
                except (ValueError, AttributeError):
                    detail = content[:200].decode(errors="replace")
            security.audit(who, node_id, path, params, status, detail)
            return Response(content, status_code=status, media_type=ctype)
        # subidas y descargas: en streaming; se registra con el código de estado inicial
        resp = await proxy.forward(request, path, remote, actor, extra=extra)
        security.audit(who, node_id, path, params, resp.status_code)
        return resp

    @app.get("/api/nodes")
    def nodes(who: dict = Depends(security.need())):
        p = who["perms"]
        out = [{"id": "local", "name": LOCAL_NAME or collector.static["hostname"], "local": True,
                "online": True, "summary": access.filter_summary(summary(local_snapshot()), p)}]
        for r in remotes.values():
            stale = time.time() - r.last_ok > max(POLL * 4, 20)
            out.append({"id": r.id, "name": r.name, "local": False,
                        "online": bool(r.snapshot) and not stale, "error": r.error,
                        "last_ok": r.last_ok or None,
                        "summary": access.filter_summary(summary(r.snapshot), p) if r.snapshot else {}})
        return [n for n in out if p.node_ok(n["id"])]

    @app.get("/api/nodes/{node_id}/snapshot")
    def node_snapshot(node_id: str, who: dict = Depends(security.need())):
        r = node_or_404(node_id, who)
        if r is None:
            return access.filter_snapshot(local_snapshot(), who["perms"])
        if not r.snapshot:
            return JSONResponse({"error": r.error or "sin datos todavía"}, status_code=503)
        return access.filter_snapshot(r.snapshot, who["perms"])

    @app.get("/api/nodes/{node_id}/history")
    async def node_history(node_id: str, range: str = "1h", who: dict = Depends(security.need())):  # noqa: A002
        r = node_or_404(node_id, who)
        if r is None:
            return collector.get_history(range)
        async with httpx.AsyncClient(timeout=10) as c:
            try:
                resp = await c.get(f"{r.url}/api/agent/history", params={"range": range}, headers=r.headers)
                resp.raise_for_status()
                return resp.json()
            except Exception as e:  # noqa: BLE001
                return JSONResponse({"error": str(e)}, status_code=502)

    # ------------------------------------------------------- correo (Resend)
    async def mail_call(who: dict | None, action: str | None, params: dict, coro):
        try:
            out = await coro
        except mail.MailError as e:
            if action:
                security.audit(who, "-", action, params, e.status, str(e))
            raise HTTPException(e.status, str(e)) from e
        if action:
            security.audit(who, "-", action, params, 200)
        return out

    @app.get("/api/mail")
    async def mail_overview(who: dict = Depends(security.need("mail"))):
        ov = await mail.overview()
        return {**ov, "config": mail.load_config(), "sent_alerts": mail.notifier.history}

    @app.get("/api/mail/emails")
    async def mail_emails(after: str = "", who: dict = Depends(security.need("mail"))):
        params = {"limit": 100, **({"after": mail.check_id(after)} if after else {})}
        return await mail_call(None, None, {}, mail.call("GET", "/emails", params=params, ttl=20))

    @app.get("/api/mail/emails/{eid}")
    async def mail_email(eid: str, who: dict = Depends(security.need("mail"))):
        return await mail_call(None, None, {}, mail.call("GET", f"/emails/{mail.check_id(eid)}", ttl=10))

    @app.post("/api/mail/emails/{eid}/cancel")
    async def mail_cancel(eid: str, who: dict = Depends(security.need("mail"))):
        return await mail_call(who, "mail/cancel", {"id": eid}, mail.call("POST", f"/emails/{mail.check_id(eid)}/cancel"))

    @app.get("/api/mail/domains/{did}")
    async def mail_domain(did: str, who: dict = Depends(security.need("mail"))):
        return await mail_call(None, None, {}, mail.call("GET", f"/domains/{mail.check_id(did)}", ttl=30))

    @app.post("/api/mail/domains/{did}/verify")
    async def mail_verify(did: str, who: dict = Depends(security.need("mail"))):
        return await mail_call(who, "mail/verify-domain", {"id": did}, mail.call("POST", f"/domains/{mail.check_id(did)}/verify"))

    @app.post("/api/mail/config")
    async def mail_config(body: dict, who: dict = Depends(security.need("mail"))):
        async def run():
            return mail.save_config(body)
        return await mail_call(who, "mail/config", body, run())

    @app.post("/api/mail/test")
    async def mail_test(body: dict, who: dict = Depends(security.need("mail"))):
        cfg = mail.load_config()
        frm = str(body.get("from") or cfg["from"] or "")
        to = [str(body.get("to"))] if body.get("to") else cfg["to"]
        subject, text, html = mail.render_alerts(
            [(LOCAL_NAME or collector.static["hostname"], {"level": "warn", "msg": "Correo de prueba: las alertas funcionan"})],
            [], os.environ.get("PUBLIC_URL") or None)
        return await mail_call(who, "mail/test", {"from": frm, "to": to},
                               mail.send(frm, to, "Prueba · " + subject.split(": ", 1)[-1], text, html,
                                         tags=[{"name": "source", "value": "homelab-test"}]))

    # ------------------------------------------- proyecto: pendientes, ideas, mapa
    from executor.app import API_VERSION as EXECUTOR_API  # la versión que trae esta misma imagen

    def need_admin(who: dict = Depends(security.need("users"))) -> dict:
        if not who["perms"].is_admin:
            raise HTTPException(403, "Solo administradores")
        return who

    @app.get("/api/project")
    async def project_view(who: dict = Depends(need_admin)):
        ping = await proxy.executor_get("ping")
        fw = await proxy.executor_get("fw/status") if ping and ping.get("host") else None
        execu = {**ping, "expected": EXECUTOR_API} if ping else None
        accounts = access.store.accounts()
        checks = project.checks(
            snap=local_snapshot() or {}, executor=execu, github_enabled=access.github_enabled(),
            github_accounts=sum(1 for a in accounts if a["kind"] == "github"), resend=mail.configured(),
            mail_cfg=mail.load_config(), public_url=os.environ.get("PUBLIC_URL", ""), agent_token=TOKEN,
            remotes=len(remotes), fw=fw)
        return {"checks": checks, "tasks": project.load_tasks(), "ideas": project.ideas_markdown(),
                "graph": project.graph_info()}

    @app.post("/api/project/task")
    def project_task(body: dict, who: dict = Depends(need_admin)):
        try:
            if body.get("delete"):
                project.delete_task(str(body["id"]))
            elif body.get("id"):
                project.update_task(str(body["id"]), done=body.get("done"), text=body.get("text"))
            else:
                return project.add_task(body.get("text"), body.get("group"))
        except (ValueError, KeyError) as e:
            raise HTTPException(400, str(e)) from e
        return {"ok": True}

    @app.get("/api/project/graph")
    def project_graph(who: dict = Depends(need_admin)):
        html = project.graph_html()
        if html is None:
            raise HTTPException(404, "Aún no hay mapa: ejecuta  graphify update .  en la carpeta del proyecto")
        # sandbox: el mapa corre aislado (origen opaco), sin acceso a la sesión ni a la API del panel
        return HTMLResponse(html, headers={"Content-Security-Policy": "sandbox allow-scripts",
                                           "X-Frame-Options": "SAMEORIGIN", "Cache-Control": "no-cache"})

    @app.post("/api/minecraft/updates")
    async def mc_updates(body: dict, who: dict = Depends(security.need("minecraft"))):
        """Pregunta a Modrinth por los hashes de los mods (el ejecutor no tiene red)."""
        try:
            return await minecraft.check(list(body.get("hashes") or []), str(body.get("loader") or ""),
                                         str(body.get("game_version") or ""))
        except minecraft.MCError as e:
            raise HTTPException(502, str(e)) from e

    @app.post("/api/reload")
    def reload_nodes(who: dict = Depends(security.need("audit"))):
        if not who["perms"].is_admin:
            raise HTTPException(403, "Solo administradores")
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
        for name in ("app.js", "manage.js", "style.css", "vendor/editor.js"):
            v = int((STATIC / name).stat().st_mtime)
            html = html.replace(f"/static/{name}\"", f"/static/{name}?v={v}\"")
        return HTMLResponse(html)
