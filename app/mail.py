"""Correo con Resend: vista de envíos y dominios, pequeñas acciones y alertas por correo.

Necesita RESEND_API_KEY en el .env. Con una clave "Full access" se ve todo; con una de
"Sending access" solo funcionan los envíos (alertas y correo de prueba).
API: https://resend.com/docs/api-reference (10 peticiones/s por equipo; User-Agent obligatorio).
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import threading
import time
from pathlib import Path

import httpx

log = logging.getLogger("mail")

API = os.environ.get("RESEND_API_BASE", "https://api.resend.com").rstrip("/")  # override solo para tests
KEY = os.environ.get("RESEND_API_KEY", "").strip()
CONFIG_FILE = Path(os.environ.get("MAIL_CONFIG", "/data/mail.json"))
ID_RE = re.compile(r"^[0-9a-fA-F-]{8,64}$")
EMAIL_RE = re.compile(r"^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$")
FROM_RE = re.compile(r"^(?:[^<>\r\n]{0,80}<)?[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+>?$")
LEVELS = ("crit", "warn")


class MailError(Exception):
    def __init__(self, msg: str, status: int = 400):
        super().__init__(msg)
        self.status = status


def configured() -> bool:
    return bool(KEY)


# ------------------------------------------------------------- cliente API
_cache: dict[str, tuple[float, object]] = {}
_lock = asyncio.Lock()


async def call(method: str, path: str, body: dict | None = None, ttl: float = 0, params: dict | None = None):
    if not KEY:
        raise MailError("Falta RESEND_API_KEY en el .env", 503)
    ck = f"{path}?{json.dumps(params, sort_keys=True)}"
    if method == "GET" and ttl and (hit := _cache.get(ck)) and time.time() - hit[0] < ttl:
        return hit[1]
    headers = {"Authorization": f"Bearer {KEY}", "User-Agent": "homelab-monitor", "Accept": "application/json"}
    async with _lock:  # serializa para no pasar del límite de 10 req/s
        try:
            async with httpx.AsyncClient(timeout=15) as c:
                r = await c.request(method, API + path, json=body, params=params, headers=headers)
        except httpx.HTTPError as e:
            raise MailError(f"No se pudo contactar con Resend ({e.__class__.__name__})", 502) from e
        await asyncio.sleep(0.12)
    try:
        data = r.json()
    except ValueError:
        data = {}
    if r.status_code >= 400:
        msg = (data.get("message") or data.get("name") or r.text[:200]) if isinstance(data, dict) else r.text[:200]
        if "restricted" in json.dumps(data).lower() or "only send" in str(msg).lower():
            raise MailError("Tu clave de Resend solo permite enviar. Para ver correos y dominios crea una clave "
                            "con permiso «Full access» y ponla en RESEND_API_KEY.", 403)
        raise MailError(f"Resend: {msg}", r.status_code if r.status_code < 500 else 502)
    quota = {k: v for k, v in r.headers.items() if k.lower() in ("x-resend-daily-quota", "x-resend-monthly-quota")}
    if quota:
        _cache["quota"] = (time.time(), quota)
    if method == "GET" and ttl:
        _cache[ck] = (time.time(), data)
    elif method != "GET":
        _cache.clear()  # tras un cambio, la próxima lectura va a Resend
    return data


def check_id(i: str) -> str:
    if not ID_RE.match(i or ""):
        raise MailError("Identificador no válido")
    return i


async def overview() -> dict:
    out: dict = {"configured": configured(), "restricted": False, "error": None}
    if not configured():
        return out
    try:
        doms = await call("GET", "/domains", ttl=60)
        emails = await call("GET", "/emails", ttl=20, params={"limit": 100})
        keys = await call("GET", "/api-keys", ttl=120)
    except MailError as e:
        out["restricted"] = e.status == 403
        out["error"] = str(e)
        return out
    out.update(domains=doms.get("data", []), emails=emails.get("data", []), has_more=emails.get("has_more"),
               api_keys=keys.get("data", []), quota=(_cache.get("quota") or (0, {}))[1])
    return out


# ------------------------------------------------------------- configuración
_cfg_lock = threading.Lock()
DEFAULT_CFG = {"enabled": False, "from": "", "to": [], "levels": ["crit"], "cooldown_min": 60,
               "send_resolved": True, "node_offline": True}


def load_config() -> dict:
    try:
        return {**DEFAULT_CFG, **json.loads(CONFIG_FILE.read_text())}
    except (OSError, ValueError):
        return dict(DEFAULT_CFG)


def save_config(c: dict) -> dict:
    cfg = load_config()
    if "from" in c:
        frm = str(c["from"] or "").strip()
        if frm and not FROM_RE.match(frm):
            raise MailError("Remitente no válido. Ejemplo: Homelab <alertas@tudominio.com>")
        cfg["from"] = frm
    if "to" in c:
        to = [x.strip() for x in (c["to"] if isinstance(c["to"], list) else str(c["to"]).split(",")) if x.strip()]
        bad = [x for x in to if not EMAIL_RE.match(x)]
        if bad:
            raise MailError(f"Correo no válido: {bad[0]}")
        if len(to) > 10:
            raise MailError("Máximo 10 destinatarios")
        cfg["to"] = to
    if "levels" in c:
        cfg["levels"] = [x for x in c["levels"] if x in LEVELS]
    if "cooldown_min" in c:
        cfg["cooldown_min"] = min(max(int(c["cooldown_min"]), 5), 24 * 60)
    for k in ("enabled", "send_resolved", "node_offline"):
        if k in c:
            cfg[k] = bool(c[k])
    if cfg["enabled"] and (not cfg["from"] or not cfg["to"]):
        raise MailError("Para activar las alertas indica remitente y al menos un destinatario")
    with _cfg_lock:
        CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = CONFIG_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(cfg, indent=1, ensure_ascii=False))
        tmp.replace(CONFIG_FILE)
    return cfg


async def send(frm: str, to: list[str], subject: str, text: str, html: str | None = None, tags=None) -> dict:
    if not FROM_RE.match(frm or ""):
        raise MailError("Remitente no válido")
    if not to or any(not EMAIL_RE.match(x) for x in to):
        raise MailError("Destinatario no válido")
    body = {"from": frm, "to": to[:50], "subject": subject[:200], "text": text}
    if html:
        body["html"] = html
    if tags:
        body["tags"] = tags
    return await call("POST", "/emails", body)


# --------------------------------------------------------- alertas por correo
def _esc(s: str) -> str:
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def render_alerts(new: list[tuple[str, dict]], resolved: list[tuple[str, dict]], url: str | None) -> tuple[str, str, str]:
    crit = sum(1 for _, a in new if a.get("level") == "crit")
    if new:
        subject = f"{'🔴' if crit else '🟡'} {len(new)} alerta{'s' if len(new) > 1 else ''} en tu homelab: {new[0][1]['msg']}"
    else:
        subject = f"✅ Resuelto en tu homelab: {resolved[0][1]['msg']}"
    lines, rows = [], []
    for title, items, color in (("Nuevas", new, None), ("Resueltas", resolved, "#16a34a")):
        if not items:
            continue
        lines.append(f"{title}:")
        rows.append(f"<h3 style='margin:18px 0 6px;font:600 15px sans-serif'>{title}</h3>")
        for node, a in items:
            lvl = "CRÍTICO" if a.get("level") == "crit" else "aviso"
            lines.append(f"  - [{node}] {a['msg']} ({lvl})")
            c = color or ("#dc2626" if a.get("level") == "crit" else "#d97706")
            rows.append(f"<div style='padding:8px 12px;margin:4px 0;border-left:4px solid {c};background:#f6f8fa;"
                        f"font:14px sans-serif'><b>{_esc(node)}</b> · {_esc(a['msg'])}</div>")
    if url:
        lines.append(f"\nAbrir el panel: {url}")
        rows.append(f"<p style='font:14px sans-serif;margin-top:18px'><a href='{_esc(url)}'>Abrir el panel</a></p>")
    rows.append("<p style='font:12px sans-serif;color:#6b7280;margin-top:22px'>Enviado por Homelab Monitor. "
                "Puedes cambiar estos avisos en Gestión → Correo.</p>")
    return subject, "\n".join(lines), "".join(rows)


class Notifier:
    """Compara las alertas de cada nodo entre una vuelta y otra y avisa por correo de los cambios."""

    def __init__(self):
        self.prev: dict[str, dict[str, dict]] | None = None
        self.last_sent: dict[str, float] = {}
        self.history: list[dict] = []

    def _log(self, ok: bool, subject: str, detail: str = "") -> None:
        self.history.insert(0, {"t": time.time(), "ok": ok, "subject": subject, "detail": detail})
        del self.history[30:]

    async def tick(self, current: dict[str, dict[str, dict]], url: str | None, audit) -> None:
        prev, self.prev = self.prev, current
        if prev is None:  # primera vuelta: lo que ya estaba no se notifica (evita correos en cada reinicio)
            return
        cfg = load_config()
        if not cfg["enabled"] or not configured():
            return
        now = time.time()
        new, resolved = [], []
        for node, alerts in current.items():
            for key, a in alerts.items():
                if key in prev.get(node, {}) or a.get("level") not in cfg["levels"]:
                    continue
                k = f"{node}|{key}"
                if now - self.last_sent.get(k, 0) < cfg["cooldown_min"] * 60:
                    continue
                self.last_sent[k] = now
                new.append((node, a))
        if cfg["send_resolved"]:
            for node, alerts in prev.items():
                for key, a in alerts.items():
                    if node in current and key not in current[node] and a.get("level") in cfg["levels"] \
                            and f"{node}|{key}" in self.last_sent:
                        resolved.append((node, a))
        if not new and not resolved:
            return
        subject, text, html = render_alerts(new, resolved, url)
        try:
            await send(cfg["from"], cfg["to"], subject, text, html, tags=[{"name": "source", "value": "homelab-alert"}])
            self._log(True, subject)
            audit({"login": "sistema", "method": "alert"}, "-", "mail/alert", {"subject": subject}, 200)
        except MailError as e:
            self._log(False, subject, str(e))
            audit({"login": "sistema", "method": "alert"}, "-", "mail/alert", {"subject": subject}, e.status, str(e))


notifier = Notifier()
