"""Control de acceso. El login es obligatorio: no hay acceso anónimo ni automático.

Formas de entrar:
  - GitHub (OAuth), si está configurado (GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET).
  - Usuario y contraseña: primero se buscan las cuentas propias del panel; si no existe ninguna con
    ese nombre, se prueba como usuario de Linux del servidor (solo si está autorizado). `root` nunca.

Las cuentas y sus permisos viven en data/access.json y se gestionan desde la página **Usuarios**
o con `cli.py`. Tipos de cuenta:
  local        cuenta del panel (contraseña propia, hash scrypt)
  linux        usuario de Linux autorizado (contraseña del sistema, /etc/shadow)
  linux_group  cualquier usuario de ese grupo de Linux
  github       cuenta de GitHub (se fija su id numérico en el primer acceso)

Permisos de cada cuenta:
  view    secciones del monitor que ve                    ("*" = todas; el resumen siempre)
  manage  containers files services firewall audit users mail ("*" = todo)
  nodes   nodos a los que tiene acceso                   (por defecto todos)
  files   carpetas a las que se limita en Archivos
"""
from __future__ import annotations

import base64
import crypt  # noqa: deprecated en 3.13; la imagen usa 3.12. Soporta yescrypt vía libcrypt del sistema.
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import threading
import time
import warnings
from pathlib import Path

import yaml

warnings.filterwarnings("ignore", category=DeprecationWarning)
log = logging.getLogger("access")

HOSTFS = os.environ.get("HOSTFS", "/hostfs").rstrip("/")
STORE_FILE = Path(os.environ.get("ACCESS_STORE", "/data/access.json"))
LEGACY_YML = Path(os.environ.get("ACCESS_FILE", "/config/access.yml"))
SESSIONS_FILE = Path(os.environ.get("SESSIONS_FILE", "/data/sessions.json"))
SESSION_IDLE = 24 * 3600
SESSION_MAX = 7 * 24 * 3600
COOKIE = "hm_session"
MIN_PASSWORD = 10

VIEW = ["overview", "alerts", "history", "containers", "processes", "network", "ports", "tailscale", "storage", "hardware"]
MANAGE = ["containers", "files", "services", "firewall", "audit", "users", "mail", "minecraft", "ai"]
ROLES = {
    "admin": {"view": "*", "manage": "*"},
    "operator": {"view": "*", "manage": ["containers", "services"]},
    "viewer": {"view": "*", "manage": []},
}
KINDS = ("local", "linux", "linux_group", "github")
NAME_RE = {
    "local": re.compile(r"^[a-z0-9][a-z0-9._-]{1,31}$"),
    "linux": re.compile(r"^[a-z_][a-z0-9_.-]{0,31}$"),
    "linux_group": re.compile(r"^[a-z_][a-z0-9_.-]{0,31}$"),
    "github": re.compile(r"^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$"),
}


class AccessError(Exception):
    pass


# --------------------------------------------------------------- permisos
class Perms:
    def __init__(self, role: str, view, manage, nodes=None, files=None):
        self.role = role
        self.view = set(VIEW) if view == "*" else {v for v in (view or []) if v in VIEW} | {"overview"}
        self.manage = set(MANAGE) if manage == "*" else {m for m in (manage or []) if m in MANAGE}
        self.nodes = None if nodes in (None, "*", []) else set(nodes)
        self.files = [f.rstrip("/") or "/" for f in files] if files else None

    def node_ok(self, node: str) -> bool:
        return self.nodes is None or node in self.nodes

    @property
    def is_admin(self) -> bool:
        return self.manage >= set(MANAGE) and self.view >= set(VIEW) and self.nodes is None

    def to_json(self) -> dict:
        return {"role": self.role, "view": sorted(self.view), "manage": sorted(self.manage),
                "nodes": sorted(self.nodes) if self.nodes is not None else None, "files": self.files}


def perms_from(p: dict | str | None) -> Perms | None:
    """{role: viewer} | {role: personalizado, view: [...], manage: [...], nodes, files} | 'viewer'"""
    if isinstance(p, str):
        p = {"role": p}
    if not isinstance(p, dict):
        return None
    role = p.get("role", "viewer")
    base = ROLES.get(role, {"view": [], "manage": []})
    custom = role not in ROLES
    return Perms(role, p.get("view", base["view"]) if custom else base["view"],
                 p.get("manage", base["manage"]) if custom else base["manage"],
                 p.get("nodes"), p.get("files"))


def clean_perms(p: dict) -> dict:
    """Valida lo que llega de la UI/CLI antes de guardarlo."""
    if not isinstance(p, dict):
        raise AccessError("Permisos no válidos")
    role = p.get("role", "viewer")
    out: dict = {"role": role if role in ROLES else "personalizado"}
    if out["role"] == "personalizado":
        out["view"] = sorted({v for v in p.get("view") or [] if v in VIEW} | {"overview"})
        out["manage"] = sorted({m for m in p.get("manage") or [] if m in MANAGE})
    nodes = [str(n) for n in p.get("nodes") or [] if str(n).strip()]
    if nodes:
        out["nodes"] = nodes
    files = [str(f).strip() for f in p.get("files") or [] if str(f).strip()]
    for f in files:
        if not f.startswith("/") or ".." in f.split("/"):
            raise AccessError(f"Carpeta no válida: {f}")
    if files:
        out["files"] = files
    return out


# ------------------------------------------------------------ contraseñas
def hash_password(pw: str) -> str:
    salt = secrets.token_bytes(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=2 ** 15, r=8, p=1, maxmem=64 * 1024 * 1024)
    return "scrypt$15$8$1$" + base64.b64encode(salt).decode() + "$" + base64.b64encode(h).decode()


def verify_password(pw: str, stored: str) -> bool:
    try:
        _, n, r, p, salt, h = stored.split("$")
        got = hashlib.scrypt(pw.encode(), salt=base64.b64decode(salt), n=2 ** int(n), r=int(r), p=int(p),
                             maxmem=64 * 1024 * 1024)
        return hmac.compare_digest(got, base64.b64decode(h))
    except (ValueError, TypeError):
        return False


def check_strength(pw: str) -> None:
    if len(pw) < MIN_PASSWORD:
        raise AccessError(f"La contraseña debe tener al menos {MIN_PASSWORD} caracteres")
    if len(pw) > 1024:
        raise AccessError("Contraseña demasiado larga")


# ----------------------------------------------------------------- almacén
class Store:
    def __init__(self):
        self.lock = threading.RLock()
        self.data: dict = {"accounts": []}
        self.mtime = -1.0

    def _load(self) -> None:
        try:
            m = STORE_FILE.stat().st_mtime
        except OSError:
            m = 0.0
        if m == self.mtime:
            return
        self.mtime = m
        if m:
            try:
                self.data = json.loads(STORE_FILE.read_text())
            except (OSError, ValueError) as e:
                log.error("access.json ilegible: %s", e)
        else:
            self.data = {"accounts": []}
            self._migrate_yaml()

    def _migrate_yaml(self) -> None:
        """Importa una sola vez el antiguo config/access.yml (users/groups -> linux/linux_group)."""
        if not LEGACY_YML.exists():
            return
        try:
            y = yaml.safe_load(LEGACY_YML.read_text()) or {}
        except (OSError, yaml.YAMLError):
            return
        for kind, key in (("linux", "users"), ("linux_group", "groups")):
            for name, p in (y.get(key) or {}).items():
                try:
                    self.data["accounts"].append({"kind": kind, "name": str(name).lower(),
                                                  "perms": clean_perms(p if isinstance(p, dict) else {"role": p}),
                                                  "created": time.time()})
                except AccessError:
                    pass
        if self.data["accounts"]:
            log.info("importadas %d cuentas desde %s", len(self.data["accounts"]), LEGACY_YML)
            self._save()

    def _save(self) -> None:
        STORE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = STORE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, indent=1, ensure_ascii=False))
        os.chmod(tmp, 0o600)
        tmp.replace(STORE_FILE)
        self.mtime = STORE_FILE.stat().st_mtime

    def accounts(self) -> list[dict]:
        with self.lock:
            self._load()
            return [dict(a) for a in self.data["accounts"]]

    def find(self, kind: str, name: str) -> dict | None:
        name = name.lower()
        return next((a for a in self.accounts() if a["kind"] == kind and a["name"] == name), None)

    def upsert(self, kind: str, name: str, perms: dict, password: str | None = None,
               display: str | None = None) -> dict:
        if kind not in KINDS:
            raise AccessError("Tipo de cuenta no válido")
        name = (name or "").strip().lower()
        if not NAME_RE[kind].match(name):
            raise AccessError("Nombre no válido")
        if kind in ("linux",) and name == "root":
            raise AccessError("root no puede entrar al panel")
        if kind == "linux" and not system_user(name):
            raise AccessError(f"No existe el usuario de Linux «{name}» en este servidor")
        if kind == "linux_group" and not system_group_exists(name):
            raise AccessError(f"No existe el grupo de Linux «{name}» en este servidor")
        perms = clean_perms(perms)
        if password:
            if kind != "local":
                raise AccessError("Solo las cuentas locales tienen contraseña propia")
            check_strength(password)
        with self.lock:
            self._load()
            acc = next((a for a in self.data["accounts"] if a["kind"] == kind and a["name"] == name), None)
            new = acc is None
            if new:
                if kind == "local" and not password:
                    raise AccessError("Las cuentas locales necesitan contraseña")
                acc = {"kind": kind, "name": name, "created": time.time()}
                self.data["accounts"].append(acc)
            old = dict(acc)
            acc["perms"] = perms
            if display is not None:
                acc["display"] = display.strip()[:60] or None
            if password:
                acc["hash"] = hash_password(password)
            try:
                self._guard_admins(None if new else old)
            except AccessError:
                if new:
                    self.data["accounts"].remove(acc)
                raise
            self._save()
            return acc

    def set_password(self, name: str, password: str) -> None:
        check_strength(password)
        with self.lock:
            self._load()
            acc = next((a for a in self.data["accounts"] if a["kind"] == "local" and a["name"] == name.lower()), None)
            if not acc:
                raise AccessError("No existe esa cuenta local")
            acc["hash"] = hash_password(password)
            self._save()

    def set_disabled(self, kind: str, name: str, disabled: bool) -> None:
        with self.lock:
            self._load()
            acc = next((a for a in self.data["accounts"] if a["kind"] == kind and a["name"] == name.lower()), None)
            if not acc:
                raise AccessError("No existe esa cuenta")
            old = dict(acc)
            acc["disabled"] = bool(disabled)
            self._guard_admins(old)
            self._save()

    def delete(self, kind: str, name: str) -> None:
        with self.lock:
            self._load()
            acc = next((a for a in self.data["accounts"] if a["kind"] == kind and a["name"] == name.lower()), None)
            if not acc:
                raise AccessError("No existe esa cuenta")
            self.data["accounts"].remove(acc)
            try:
                self._guard_admins(acc)
            except AccessError:
                self.data["accounts"].append(acc)
                raise
            self._save()

    def touch(self, kind: str, name: str, **extra) -> None:
        with self.lock:
            self._load()
            acc = next((a for a in self.data["accounts"] if a["kind"] == kind and a["name"] == name.lower()), None)
            if acc:
                acc["last_login"] = time.time()
                acc.update(extra)
                self._save()

    def _guard_admins(self, restore: dict | None) -> None:
        """Nunca puede quedar el panel sin ningún administrador activo."""
        def admin(a):
            p = perms_from(a.get("perms"))
            return p and p.is_admin and not a.get("disabled") and a["kind"] != "linux_group"
        if any(admin(a) for a in self.data["accounts"]):
            return
        if restore is not None:
            for a in self.data["accounts"]:
                if a["kind"] == restore["kind"] and a["name"] == restore["name"]:
                    a.clear()
                    a.update(restore)
        raise AccessError("Debe quedar al menos un administrador activo")


store = Store()


def github_enabled() -> bool:
    return bool(os.environ.get("GITHUB_CLIENT_ID") and os.environ.get("GITHUB_CLIENT_SECRET"))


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


def system_group_exists(name: str) -> bool:
    return any(g[0] == name for g in _read("/etc/group"))


def _dummy_hash() -> str:
    """Hash señuelo con el mismo coste que uno real (yescrypt, el de Ubuntu/Debian actuales)."""
    for salt in ("$y$j9T$F5Jx5fExrKuPp53xLKQ..1$", crypt.mksalt(crypt.METHOD_SHA512)):
        h = crypt.crypt("señuelo", salt)
        if h and not h.startswith("*"):
            return h
    raise RuntimeError("libcrypt no puede calcular hashes de contraseñas")


_DUMMY_HASH = _dummy_hash()
_DUMMY_SCRYPT = hash_password("señuelo")


def check_password(username: str, password: str) -> bool:
    """Contraseña de Linux contra /etc/shadow."""
    shadow = {p[0]: p[1] for p in _read("/etc/shadow") if len(p) > 1}
    h = shadow.get(username, "")
    usable = h and not h.startswith(("!", "*")) and h.startswith("$")
    # se calcula siempre un hash para no revelar si el usuario existe por el tiempo de respuesta
    got = crypt.crypt(password, h if usable else _DUMMY_HASH) or ""
    return bool(usable) and hmac.compare_digest(got, h)


def linux_account(username: str) -> dict | None:
    """Cuenta que autoriza a este usuario de Linux (directa o por grupo; gana la de más permisos)."""
    if username == "root":
        return None
    u = system_user(username)
    if not u:
        return None
    accs = [a for a in store.accounts() if not a.get("disabled") and (
        (a["kind"] == "linux" and a["name"] == username) or (a["kind"] == "linux_group" and a["name"] in u["groups"]))]
    direct = [a for a in accs if a["kind"] == "linux"]
    if direct:
        return direct[0]
    if not accs:
        return None
    return max(accs, key=lambda a: (len(perms_from(a["perms"]).manage), len(perms_from(a["perms"]).view)))


def authenticate(username: str, password: str) -> tuple[str, str] | None:
    """Login de usuario/contraseña. Devuelve (tipo, nombre) o None."""
    username = username.strip().lower()
    if not username or len(password) > 1024:
        return None
    local = store.find("local", username)
    if local:
        ok = verify_password(password, local.get("hash", "")) and not local.get("disabled")
        return ("local", username) if ok else None
    verify_password(password, _DUMMY_SCRYPT)  # mismo coste aunque no sea cuenta local
    if check_password(username, password) and linux_account(username):
        return ("linux", username)
    return None


def principal(kind: str, name: str) -> dict | None:
    """Permisos actuales de una sesión (se recalculan en cada petición: revocar es inmediato)."""
    if kind == "local":
        a = store.find("local", name)
        display = (a or {}).get("display")
    elif kind == "linux":
        a = linux_account(name)
        display = (system_user(name) or {}).get("gecos")
    elif kind == "github":
        a = store.find("github", name)
        display = (a or {}).get("display")
    else:
        return None
    if not a or a.get("disabled"):
        return None
    p = perms_from(a.get("perms"))
    return {"login": name, "name": display or name, "method": kind, "perms": p} if p else None


def github_account(login: str, gh_id: int) -> dict | None:
    """Cuenta de GitHub autorizada. El id numérico se fija en el primer acceso: si alguien
    renombra su cuenta al nombre de otro, no hereda su acceso."""
    a = store.find("github", login)
    if not a or a.get("disabled"):
        return None
    if a.get("github_id") and a["github_id"] != gh_id:
        log.warning("github %s: id %s no coincide con el registrado", login, gh_id)
        return None
    store.touch("github", login, github_id=gh_id)
    return a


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


def _save_sessions() -> None:
    try:
        SESSIONS_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = SESSIONS_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(_sessions))
        os.chmod(tmp, 0o600)
        tmp.replace(SESSIONS_FILE)
    except OSError as e:
        log.warning("no se pudieron guardar las sesiones: %s", e)


try:
    _sessions.update(json.loads(SESSIONS_FILE.read_text()))
except (OSError, ValueError):
    pass


def new_session(kind: str, name: str, ip: str | None) -> str:
    token = secrets.token_urlsafe(32)
    now = time.time()
    with _slock:
        _sessions[_h(token)] = {"kind": kind, "user": name, "created": now, "last": now, "ip": ip,
                                "id": secrets.token_hex(6)}
        _save_sessions()
    return token


def session_of(token: str | None) -> tuple[str, str] | None:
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
            _save_sessions()
            return None
        if now - s["last"] > 60:  # no escribir a disco en cada petición
            s["last"] = now
            _save_sessions()
        return s.get("kind", "linux"), s["user"]


def end_session(token: str | None) -> None:
    if token:
        with _slock:
            if _sessions.pop(_h(token), None):
                _save_sessions()


def list_sessions() -> list[dict]:
    now = time.time()
    with _slock:
        return [{"id": s.get("id"), "kind": s.get("kind", "linux"), "user": s["user"], "ip": s.get("ip"),
                 "created": s["created"], "last": s["last"]}
                for s in _sessions.values()
                if now - s["last"] <= SESSION_IDLE and now - s["created"] <= SESSION_MAX]


def revoke_sessions(sid: str | None = None, kind: str | None = None, user: str | None = None) -> int:
    with _slock:
        drop = [k for k, s in _sessions.items()
                if (sid and s.get("id") == sid) or (user and s["user"] == user and s.get("kind", "linux") == kind)]
        for k in drop:
            _sessions.pop(k)
        if drop:
            _save_sessions()
        return len(drop)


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
