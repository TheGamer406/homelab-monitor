"""Control de acceso: quién entra (Tailscale o usuario del servidor) y qué puede ver/hacer.

Configuración en config/access.yml (ver config/access.example.yml). Se recarga sola al cambiar.

Permisos de cada persona:
  view    secciones del monitor que ve        ("*" = todas)
  manage  qué puede gestionar: containers, files, services, firewall, audit ("*" = todo)
  nodes   nodos a los que tiene acceso        (por defecto todos)
  files   carpetas a las que se limita en el gestor de archivos (por defecto, todas las permitidas)
"""
from __future__ import annotations

import crypt  # noqa: deprecated en 3.13; la imagen usa 3.12. Soporta yescrypt vía libcrypt del sistema.
import hashlib
import hmac
import json
import logging
import os
import secrets
import threading
import time
import warnings
from pathlib import Path

import yaml

warnings.filterwarnings("ignore", category=DeprecationWarning)
log = logging.getLogger("access")

ACCESS_FILE = Path(os.environ.get("ACCESS_FILE", "/config/access.yml"))
HOSTFS = os.environ.get("HOSTFS", "/hostfs").rstrip("/")
SESSIONS_FILE = Path(os.environ.get("SESSIONS_FILE", "/data/sessions.json"))
SESSION_IDLE = 24 * 3600
SESSION_MAX = 7 * 24 * 3600
COOKIE = "hm_session"

VIEW = ["overview", "alerts", "history", "containers", "processes", "network", "ports", "tailscale", "storage", "hardware"]
MANAGE = ["containers", "files", "services", "firewall", "audit"]
BUILTIN_ROLES = {
    "admin": {"view": "*", "manage": "*"},
    "operator": {"view": "*", "manage": ["containers", "services"]},
    "viewer": {"view": "*", "manage": []},
}


# --------------------------------------------------------------- permisos
class Perms:
    def __init__(self, role: str, view, manage, nodes=None, files=None):
        self.role = role
        self.view = set(VIEW) if view == "*" else {v for v in (view or []) if v in VIEW} | {"overview"}
        self.manage = set(MANAGE) if manage == "*" else {m for m in (manage or []) if m in MANAGE}
        self.nodes = None if nodes in (None, "*") else set(nodes)
        self.files = [f.rstrip("/") or "/" for f in files] if files else None

    def node_ok(self, node: str) -> bool:
        return self.nodes is None or node in self.nodes

    def to_json(self) -> dict:
        return {"role": self.role, "view": sorted(self.view), "manage": sorted(self.manage),
                "nodes": sorted(self.nodes) if self.nodes is not None else None, "files": self.files}


ADMIN = lambda: Perms("admin", "*", "*")  # noqa: E731


class Config:
    def __init__(self):
        self.mtime = -1.0
        self.data: dict = {}

    def get(self) -> dict:
        try:
            m = ACCESS_FILE.stat().st_mtime
        except OSError:
            m = 0.0
        if m != self.mtime:
            self.mtime = m
            try:
                self.data = (yaml.safe_load(ACCESS_FILE.read_text()) or {}) if m else {}
                log.info("access.yml cargado: %d usuarios, %d grupos", len(self.data.get("users") or {}),
                         len(self.data.get("groups") or {}))
            except (OSError, yaml.YAMLError) as e:
                log.error("access.yml inválido, se ignora: %s", e)
                self.data = {}
        return self.data


config = Config()


def perms_from(entry, label: str) -> Perms | None:
    """entry: 'viewer' | {role: x, view: [...], manage: [...], nodes: [...], files: [...]}"""
    roles = {**BUILTIN_ROLES, **(config.get().get("roles") or {})}
    if isinstance(entry, str):
        entry = {"role": entry}
    if not isinstance(entry, dict):
        return None
    base = roles.get(entry.get("role", "viewer"))
    if base is None:
        log.warning("rol desconocido para %s: %s", label, entry.get("role"))
        return None
    overrides = {k: v for k, v in entry.items() if k != "role"}
    merged = {**base, **overrides}
    label = entry.get("role", "viewer")
    if set(overrides) & {"view", "manage"}:
        label = "personalizado"
    return Perms(label, merged.get("view", "*"), merged.get("manage", []), merged.get("nodes"), merged.get("files"))


def login_enabled() -> bool:
    c = config.get()
    return bool(c.get("users") or c.get("groups"))


# ------------------------------------------------------- usuarios del host
def _read(path: str) -> list[list[str]]:
    try:
        with open(f"{HOSTFS}{path}") as f:
            return [line.rstrip("\n").split(":") for line in f if line.strip() and not line.startswith("#")]
    except OSError:
        return []


def system_user(username: str) -> dict | None:
    for p in _read("/etc/passwd"):
        if len(p) >= 7 and p[0] == username:
            gid = p[3]
            groups = {g[0] for g in _read("/etc/group") if len(g) >= 4 and (username in g[3].split(",") or g[2] == gid)}
            return {"name": p[0], "uid": int(p[2]), "gecos": p[4].split(",")[0], "groups": groups}
    return None


def user_perms(username: str) -> Perms | None:
    """Permisos de un usuario del servidor según access.yml (usuario > grupos)."""
    if username == "root":
        return None
    c = config.get()
    u = system_user(username)
    if not u:
        return None
    users = c.get("users") or {}
    if username in users:
        return perms_from(users[username], username)
    # por grupos: el de más permisos gana (orden admin > operator > resto)
    found = [perms_from(v, f"grupo {g}") for g, v in (c.get("groups") or {}).items() if g in u["groups"]]
    found = [p for p in found if p]
    if not found:
        return None
    return max(found, key=lambda p: (len(p.manage), len(p.view)))


def _dummy_hash() -> str:
    """Hash señuelo con el mismo coste que uno real (yescrypt, el de Ubuntu/Debian actuales)."""
    for salt in ("$y$j9T$F5Jx5fExrKuPp53xLKQ..1$", crypt.mksalt(crypt.METHOD_SHA512)):
        h = crypt.crypt("señuelo", salt)
        if h and not h.startswith("*"):
            return h
    raise RuntimeError("libcrypt no puede calcular hashes de contraseñas")


_DUMMY_HASH = _dummy_hash()


def check_password(username: str, password: str) -> bool:
    shadow = {p[0]: p[1] for p in _read("/etc/shadow") if len(p) > 1}
    h = shadow.get(username, "")
    usable = h and not h.startswith(("!", "*")) and h.startswith("$")
    # se calcula siempre un hash para no revelar si el usuario existe por el tiempo de respuesta
    got = crypt.crypt(password, h if usable else _DUMMY_HASH) or ""
    return bool(usable) and hmac.compare_digest(got, h)


# ------------------------------------------------------ intentos fallidos
_fails: dict[str, list[float]] = {}
FAIL_WINDOW = 600
FAIL_MAX = {"user": 5, "ip": 20}   # por usuario (contra adivinar una clave) y por IP (contra probar muchos usuarios)


def blocked_for(*keys: str) -> int:
    now = time.time()
    worst = 0
    for k in keys:
        lst = [t for t in _fails.get(k, []) if now - t < FAIL_WINDOW]
        _fails[k] = lst
        if len(lst) >= FAIL_MAX[k.split(":", 1)[0]]:
            worst = max(worst, int(FAIL_WINDOW - (now - lst[0])))
    return worst


def add_fail(*keys: str) -> None:
    for k in keys:
        _fails.setdefault(k, []).append(time.time())


def clear_fails(*keys: str) -> None:
    for k in keys:
        _fails.pop(k, None)


# ---------------------------------------------------------------- sesiones
_sessions: dict[str, dict] = {}
_slock = threading.Lock()


def _h(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _save() -> None:
    try:
        SESSIONS_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = SESSIONS_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(_sessions))
        os.chmod(tmp, 0o600)
        tmp.replace(SESSIONS_FILE)
    except OSError as e:
        log.warning("no se pudieron guardar las sesiones: %s", e)


def _load() -> None:
    try:
        _sessions.update(json.loads(SESSIONS_FILE.read_text()))
    except (OSError, ValueError):
        pass


_load()


def new_session(username: str, ip: str | None) -> str:
    token = secrets.token_urlsafe(32)
    now = time.time()
    with _slock:
        _sessions[_h(token)] = {"user": username, "created": now, "last": now, "ip": ip}
        _save()
    return token


def session_user(token: str | None) -> str | None:
    if not token:
        return None
    k = _h(token)
    now = time.time()
    with _slock:
        s = _sessions.get(k)
        if not s:
            return None
        if now - s["last"] > SESSION_IDLE or now - s["created"] > SESSION_MAX:
            _sessions.pop(k, None)
            _save()
            return None
        if now - s["last"] > 60:  # no escribir a disco en cada petición
            s["last"] = now
            _save()
        return s["user"]


def end_session(token: str | None) -> None:
    if token:
        with _slock:
            if _sessions.pop(_h(token), None):
                _save()


# --------------------------------------------------------- snapshot filtrado
def filter_snapshot(s: dict, p: Perms) -> dict:
    """Quita del snapshot lo que esta persona no puede ver, manteniendo la forma de los datos."""
    if not s or p.view >= set(VIEW):
        return s
    s = dict(s)
    v = p.view
    if "containers" not in v:
        c = s.get("containers") or {}
        s["containers"] = {"available": False, "items": [], "running": c.get("running"), "total": c.get("total")}
    if "processes" not in v:
        s["processes"] = {"count": s["processes"]["count"], "threads": s["processes"]["threads"], "top": []}
    net = dict(s.get("network") or {})
    if "network" not in v:
        net["interfaces"], net["public_ip"] = [], None
    if "ports" not in v:
        net["listening"] = []
    if "tailscale" not in v and "network" not in v:
        net["tailscale"] = None
    elif "tailscale" not in v and net.get("tailscale"):
        net["tailscale"] = {**net["tailscale"], "peers": []}
    s["network"] = net
    if "storage" not in v:
        s["disks"] = []
        s["disk_io"] = {**s["disk_io"], "devices": []}
    if "hardware" not in v:
        s["temps"], s["gpus"] = [], []
        s["cpu"] = {**s["cpu"], "per_core": []}
    # alertas de CPU/RAM (section=processes) son información general: van con el resumen
    sec_ok = {"containers": "containers", "hardware": "hardware", "storage": "storage"}
    s["alerts"] = [a for a in s.get("alerts", []) if sec_ok.get(a.get("section"), "overview") in v] if "alerts" in v else []
    return s


def filter_summary(sm: dict, p: Perms) -> dict:
    if not sm or p.view >= set(VIEW):
        return sm
    sm = dict(sm)
    if "network" not in p.view and "tailscale" not in p.view:
        sm["ts_ip"] = None
    sm["alerts"] = [] if "alerts" not in p.view else sm.get("alerts", [])
    return sm
