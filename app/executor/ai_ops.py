"""Sesiones de Claude Code con Remote Control (para abrirlas desde el celular o claude.ai/code).

Cada sesión corre en una sesión de tmux del usuario de Linux dueño de `~/.claude`
(`CLAUDE_USER`, o el único usuario con esa carpeta). Las que arranca el panel se llaman
`hm-ai-*`; también se muestran (y se pueden parar) las sesiones de tmux de ese usuario cuyo
proceso es `claude`.

- Nueva: `claude remote-control` en una carpeta de FILE_ROOTS.
- Reabrir: `claude --resume <id> --remote-control` de una conversación del historial.
- Borrar: la conversación entera (transcripción, copias de archivos, entorno, tareas y sus
  líneas en history.jsonl). No borra la copia que pueda quedar en claude.ai.

tmux se lanza con `systemd-run --scope` para que la sesión quede fuera del cgroup del
ejecutor: así sigue viva aunque se recree el contenedor. Nada pasa por una shell.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import time

from fastapi import APIRouter
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from . import host
from .app import bad
from .files_ops import cpath, host_realpath, resolve

router = APIRouter()
PREFIX = "hm-ai-"
SESSION_RE = re.compile(r"^[A-Za-z0-9_.-]{1,80}$")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
URL_RE = re.compile(r"https://claude\.ai/code[^\s\"'<>]*")
MODES = {"default", "acceptEdits", "auto", "plan"}
# Teclas que se pueden mandar a una sesión (para responder «¿confías en esta carpeta?» y similares)
KEYS = {"Enter": "Enter", "Escape": "Escape", "Up": "Up", "Down": "Down", "1": "1", "2": "2", "3": "3", "y": "y", "n": "n"}
FMT = "\t".join(["#{session_name}", "#{session_created}", "#{pane_current_path}", "#{pane_pid}",
                 "#{pane_current_command}", "#{@hm_kind}", "#{@hm_id}", "#{@hm_label}", "#{session_attached}"])


# ------------------------------------------------------------------ usuario
def _passwd() -> list[list[str]]:
    try:
        with open(cpath("/etc/passwd")) as f:
            return [line.rstrip("\n").split(":") for line in f if line.count(":") >= 6]
    except OSError:
        return []


def claude_user() -> dict:
    """Usuario de Linux que usa Claude Code: CLAUDE_USER o el único con ~/.claude."""
    want = os.environ.get("CLAUDE_USER", "").strip()
    users = [p for p in _passwd() if p[2].isdigit() and (int(p[2]) >= 1000 or p[0] == want) and p[0] != "nobody"]
    if want:
        users = [p for p in users if p[0] == want]
        if not users:
            bad(f"CLAUDE_USER={want} no existe en el host", 409)
    else:
        users = [p for p in users if os.path.isdir(cpath(p[5]) + "/.claude")]
        if not users:
            bad("Ningún usuario tiene Claude Code (~/.claude). Inícialo una vez en el servidor.", 409)
        if len(users) > 1:
            bad("Varios usuarios usan Claude Code: indica cuál con CLAUDE_USER en .env", 409)
    p = users[0]
    if int(p[2]) == 0:
        bad("Claude Code no se lanza como root", 409)
    return {"name": p[0], "uid": int(p[2]), "gid": int(p[3]), "home": p[5].rstrip("/") or "/"}


def claude_bin(u: dict) -> str | None:
    for p in (f"{u['home']}/.local/bin/claude", "/usr/local/bin/claude", "/usr/bin/claude"):
        # suele ser un enlace absoluto (a ~/.local/share/claude/versions/…): resolverlo en el host
        if os.path.isfile(cpath(host_realpath(p))):
            return p
    return None


def _path_env(u: dict) -> str:
    return f"{u['home']}/.local/bin:/usr/local/bin:/usr/bin:/bin"


def tmux(u: dict, *args: str, check: bool = True, timeout: float = 15) -> str:
    """tmux como el usuario (cliente corto: lista, captura, mata…)."""
    return host.run(["runuser", "-u", u["name"], "--", "env", "-i", f"HOME={u['home']}", f"USER={u['name']}",
                     f"PATH={_path_env(u)}", "LANG=C.UTF-8", "tmux", *args], check=check, timeout=timeout)


def spawn(u: dict, name: str, cwd: str, cmd: list[str], kind: str, label: str, sid: str = "") -> None:
    """Crea la sesión de tmux en un scope propio de systemd (sobrevive al ejecutor)."""
    env = {"HOME": u["home"], "USER": u["name"], "LOGNAME": u["name"], "PATH": _path_env(u),
           "LANG": "C.UTF-8", "TERM": "xterm-256color"}
    run = ["systemd-run", "--quiet", "--collect", "--scope", f"--uid={u['uid']}", f"--gid={u['gid']}",
           "--description=Homelab Monitor: sesión de Claude"]
    run += [f"--setenv={k}={v}" for k, v in env.items()]
    # con 2+ argumentos tmux ejecuta el comando directamente, sin shell
    run += ["--", "tmux", "new-session", "-d", "-s", name, "-x", "220", "-y", "50", "-c", cwd]
    run += [x for k, v in env.items() for x in ("-e", f"{k}={v}")]
    run += cmd
    host.run(run, timeout=30)
    for k, v in (("@hm_kind", kind), ("@hm_label", label), ("@hm_id", sid)):
        tmux(u, "set-option", "-t", name, k, v, check=False)


# ------------------------------------------------------------------ sesiones vivas
def parse_panes(text: str) -> list[dict]:
    out, seen = [], set()
    for line in text.splitlines():
        p = line.split("\t")
        if len(p) < 9 or p[0] in seen:
            continue
        seen.add(p[0])
        managed = p[0].startswith(PREFIX)
        if not managed and p[4] != "claude":
            continue  # sesiones de tmux que no son de Claude: no son nuestras
        out.append({"name": p[0], "created": int(p[1]) if p[1].isdigit() else None, "cwd": p[2],
                    "pid": int(p[3]) if p[3].isdigit() else None, "command": p[4], "managed": managed,
                    "kind": p[5], "session_id": p[6] or None,
                    "label": p[7] or p[0], "attached": p[8] not in ("", "0"), "alive": p[4] == "claude"})
    return out


def find_url(screen: str) -> str | None:
    urls = URL_RE.findall(screen)
    return urls[-1] if urls else None


def capture(u: dict, name: str, lines: int = 200) -> str:
    return tmux(u, "capture-pane", "-p", "-J", "-t", f"={name}:", "-S", f"-{lines}", check=False)


def sessions(u: dict) -> list[dict]:
    return parse_panes(tmux(u, "list-panes", "-a", "-F", FMT, check=False))


def running(u: dict) -> list[dict]:
    items = sessions(u)
    for s in items:
        s["url"] = find_url(capture(u, s["name"], 400))
    return items


def check_session(u: dict, name: str) -> dict:
    if not SESSION_RE.match(name or ""):
        bad("Nombre de sesión no válido")
    s = next((x for x in sessions(u) if x["name"] == name), None)
    if not s:
        bad("Esa sesión ya no existe (o no es de Claude)", 404)
    return s


# ------------------------------------------------------------------ historial
_cache: dict[str, tuple[tuple, dict]] = {}
HEAD, TAIL = 256 * 1024, 256 * 1024


def _text(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(c.get("text", "") for c in content if isinstance(c, dict) and c.get("type") == "text")
    return ""


def summarize(lines: list[str]) -> dict:
    """Datos de una conversación a partir de líneas de su .jsonl (principio y final del archivo)."""
    d = {"cwd": None, "title": None, "first": None, "branch": None, "messages": 0, "last": None}
    for line in lines:
        try:
            o = json.loads(line)
        except ValueError:
            continue
        if not isinstance(o, dict):
            continue
        t = o.get("type")
        d["cwd"] = d["cwd"] or o.get("cwd")
        d["branch"] = o.get("gitBranch") or d["branch"]
        if t in ("custom-title",) and o.get("customTitle"):
            d["title"] = o["customTitle"]
            d["custom"] = True
        elif t == "ai-title" and o.get("aiTitle") and not d.get("custom"):
            d["title"] = o["aiTitle"]
        elif t == "summary" and o.get("summary") and not d["title"]:
            d["title"] = o["summary"]
        elif t in ("user", "assistant"):
            d["messages"] += 1
            d["last"] = o.get("timestamp") or d["last"]
            if t == "user" and not d["first"] and not o.get("isMeta"):
                txt = _text((o.get("message") or {}).get("content")).strip()
                if txt and not txt.startswith("<"):
                    d["first"] = txt[:200]
    d.pop("custom", None)
    return d


def _read_ends(path: str) -> list[str]:
    size = os.path.getsize(path)
    with open(path, "rb") as f:
        head = f.read(HEAD)
        tail = b""
        if size > HEAD:
            f.seek(max(HEAD, size - TAIL))
            tail = f.read()
    lines = head.decode(errors="replace").splitlines()
    if size > HEAD:
        lines = lines[:-1] + tail.decode(errors="replace").splitlines()[1:]
    return lines


def projects_dir(u: dict) -> str:
    return cpath(f"{u['home']}/.claude/projects")


def history(u: dict) -> list[dict]:
    base = projects_dir(u)
    out = []
    try:
        dirs = os.listdir(base)
    except OSError:
        return []
    for dname in dirs:
        dpath = os.path.join(base, dname)
        if not os.path.isdir(dpath):
            continue
        for fn in os.listdir(dpath):
            sid = fn[:-6]
            if not fn.endswith(".jsonl") or not UUID_RE.match(sid):
                continue
            fp = os.path.join(dpath, fn)
            try:
                st = os.stat(fp)
            except OSError:
                continue
            key = (st.st_mtime, st.st_size)
            hit = _cache.get(fp)
            if hit and hit[0] == key:
                info = hit[1]
            else:
                try:
                    info = summarize(_read_ends(fp))
                except OSError:
                    continue
                _cache[fp] = (key, info)
            if not info["messages"]:
                continue  # sesiones vacías (abiertas y cerradas sin escribir nada)
            out.append({"id": sid, "project": dname, "mtime": st.st_mtime, "size": st.st_size, **info})
    out.sort(key=lambda x: x["mtime"], reverse=True)
    return out


def find_session_file(u: dict, sid: str) -> tuple[str, str]:
    if not UUID_RE.match(sid or ""):
        bad("Identificador de conversación no válido")
    base = projects_dir(u)
    for dname in os.listdir(base) if os.path.isdir(base) else []:
        fp = os.path.join(base, dname, sid + ".jsonl")
        if os.path.isfile(fp):
            return fp, dname
    bad("No encontré esa conversación", 404)


# ------------------------------------------------------------------ rutas
@router.get("/status")
def status():
    u = claude_user()
    live = running(u)
    ids = {s["session_id"] for s in live if s["session_id"]}
    hist = history(u)
    for h in hist:
        h["running"] = h["id"] in ids
    return {"user": u["name"], "claude": claude_bin(u), "running": live, "history": hist}


@router.get("/screen", response_class=PlainTextResponse)
def screen(name: str, lines: int = 120):
    u = claude_user()
    check_session(u, name)
    return capture(u, name, min(max(lines, 20), 2000)).rstrip() + "\n"


def _label(raw: str | None, fallback: str) -> str:
    s = " ".join((raw or "").split())[:60]
    if any(ord(c) < 32 for c in s):
        bad("Nombre no válido")
    return s or fallback


def _slug(s: str) -> str:
    return (re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:30] or "sesion")


class Start(BaseModel):
    path: str
    name: str | None = None
    mode: str = "default"


@router.post("/start")
def start(b: Start):
    u = claude_user()
    exe = claude_bin(u)
    if not exe:
        bad("No encuentro el ejecutable de claude (~/.local/bin/claude)", 409)
    real, _root = resolve(b.path)
    if not os.path.isdir(cpath(real)):
        bad("Eso no es una carpeta")
    if b.mode not in MODES:
        bad("Modo de permisos no permitido")
    label = _label(b.name, os.path.basename(real) or real)
    name = f"{PREFIX}{_slug(label)}-{int(time.time()) % 100000}"
    cmd = [exe, "remote-control", "--name", label, "--spawn", "same-dir"]
    if b.mode != "default":
        cmd += ["--permission-mode", b.mode]
    spawn(u, name, real, cmd, "remote-control", label)
    return {"ok": True, "name": name}


class Resume(BaseModel):
    id: str
    name: str | None = None


@router.post("/resume")
def resume(b: Resume):
    u = claude_user()
    exe = claude_bin(u)
    if not exe:
        bad("No encuentro el ejecutable de claude (~/.local/bin/claude)", 409)
    fp, _proj = find_session_file(u, b.id)
    if any(s["session_id"] == b.id for s in sessions(u)):
        bad("Esa conversación ya está abierta", 409)
    info = summarize(_read_ends(fp))
    cwd = info.get("cwd")
    if not cwd:
        bad("No sé en qué carpeta se hizo esa conversación", 409)
    real, _root = resolve(cwd)
    if not os.path.isdir(cpath(real)):
        bad(f"La carpeta {cwd} ya no existe", 409)
    label = _label(b.name, info.get("title") or os.path.basename(real))
    name = f"{PREFIX}r-{b.id[:8]}"
    spawn(u, name, real, [exe, "--resume", b.id, "--remote-control", label], "resume", label, b.id)
    return {"ok": True, "name": name}


class Target(BaseModel):
    name: str


@router.post("/stop")
def stop(b: Target):
    u = claude_user()
    check_session(u, b.name)
    tmux(u, "kill-session", "-t", f"={b.name}")
    return {"ok": True}


class Keys(BaseModel):
    name: str
    key: str


@router.post("/keys")
def keys(b: Keys):
    u = claude_user()
    if b.key not in KEYS:
        bad("Tecla no permitida")
    s = check_session(u, b.name)
    if not s["managed"]:
        bad("Solo se pueden mandar teclas a las sesiones abiertas desde el panel", 403)
    tmux(u, "send-keys", "-t", f"={b.name}:", KEYS[b.key])
    return {"ok": True}


class Delete(BaseModel):
    id: str


def _drop_history_lines(path: str, sid: str) -> int:
    """Quita de history.jsonl las líneas de esa conversación (conservando dueño y permisos)."""
    if not os.path.isfile(path):
        return 0
    st = os.stat(path)
    keep, removed = [], 0
    with open(path, encoding="utf-8", errors="surrogateescape") as f:
        for line in f:
            if f'"{sid}"' in line:
                try:
                    if json.loads(line).get("sessionId") == sid:
                        removed += 1
                        continue
                except ValueError:
                    pass
            keep.append(line)
    if removed:
        tmp = path + ".hm-tmp"
        with open(tmp, "w", encoding="utf-8", errors="surrogateescape") as f:
            f.writelines(keep)
        os.chown(tmp, st.st_uid, st.st_gid)
        os.chmod(tmp, st.st_mode & 0o7777)
        os.replace(tmp, path)
    return removed


@router.post("/delete")
def delete(b: Delete):
    u = claude_user()
    fp, _proj = find_session_file(u, b.id)
    if any(s["session_id"] == b.id for s in sessions(u)):
        bad("Esa conversación está abierta: ciérrala antes de borrarla", 409)
    if time.time() - os.path.getmtime(fp) < 60:
        bad("Esa conversación se usó hace menos de un minuto (puede estar abierta). Espera y vuelve a intentarlo.", 409)
    claude = cpath(f"{u['home']}/.claude")
    removed = []
    targets = [fp, fp[:-6], f"{claude}/file-history/{b.id}", f"{claude}/session-env/{b.id}"]
    todos = f"{claude}/todos"
    if os.path.isdir(todos):
        targets += [os.path.join(todos, f) for f in os.listdir(todos) if f.startswith(b.id)]
    for t in targets:
        # todo lo que se borra está dentro de ~/.claude y no es un enlace
        if not t.startswith(claude + "/") or os.path.islink(t):
            continue
        if os.path.isdir(t):
            shutil.rmtree(t)
            removed.append(t[len(claude) + 1:] + "/")
        elif os.path.isfile(t):
            os.remove(t)
            removed.append(t[len(claude) + 1:])
    lines = _drop_history_lines(f"{claude}/history.jsonl", b.id)
    _cache.pop(fp, None)
    return {"ok": True, "removed": removed, "history_lines": lines}
