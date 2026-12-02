"""Servidores de Minecraft (Java) en contenedores Docker.

Detecta los contenedores de `itzg/minecraft-server` (o con la etiqueta `homelab.minecraft=true`)
y su carpeta de datos (lo montado en /data). Lee los archivos del servidor (server.properties,
mods, jugadores en NBT, logs) y habla con el juego por RCON con `docker exec <c> rcon-cli`,
así que no necesita red ni la contraseña de RCON.

Solo actúa sobre esos contenedores: el nombre que llega se comprueba contra los detectados.
Las acciones son una lista cerrada (`ACTIONS`); la consola acepta comandos del juego (nunca
del host), de una línea, y todo queda en el registro del hub.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import tomllib
import zipfile

from fastapi import APIRouter
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from . import host, nbt
from .app import bad
from .docker_ops import _docker, _inspect

router = APIRouter()
IMAGES = tuple(x.strip() for x in os.environ.get("MC_IMAGES", "itzg/minecraft-server").split(",") if x.strip())
LABEL = "homelab.minecraft"
PLAYER_RE = re.compile(r"^[A-Za-z0-9_]{1,16}$")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
JAR_RE = re.compile(r"^[^/\\\x00]{1,200}\.jar(\.disabled)?$")
ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
# server.properties que no salen del ejecutor
SECRET_PROPS = {"rcon.password", "management-server-secret"}
GAMEMODES = ("survival", "creative", "adventure", "spectator")
WEATHER = ("clear", "rain", "thunder")
TIMES = ("day", "noon", "night", "midnight")
DIFFICULTIES = ("peaceful", "easy", "normal", "hard")


# ------------------------------------------------------------- descubrimiento
def _is_mc(c: dict) -> bool:
    labels = c.get("Labels") or {}
    if str(labels.get(LABEL, "")).lower() in ("false", "0", "no"):
        return False
    image = (c.get("Image") or "").split("@")[0]
    return str(labels.get(LABEL, "")).lower() in ("true", "1", "yes") or any(image.startswith(i) for i in IMAGES)


def _data_dir(info: dict) -> str | None:
    for m in info.get("Mounts") or []:
        if m.get("Destination") == "/data" and m.get("Source"):
            return m["Source"]
    return None


def _env(info: dict) -> dict:
    out = {}
    for e in (info.get("Config") or {}).get("Env") or []:
        k, _, v = e.partition("=")
        out[k] = v
    return out


def _summary(info: dict) -> dict:
    env = _env(info)
    st = info.get("State") or {}
    labels = (info.get("Config") or {}).get("Labels") or {}
    ports = []
    for k, v in ((info.get("NetworkSettings") or {}).get("Ports") or {}).items():
        for b in v or []:
            ports.append({"container": k, "host": b.get("HostPort"), "ip": b.get("HostIp")})
    return {
        "name": info["Name"].lstrip("/"), "state": st.get("Status"), "running": bool(st.get("Running")),
        "started": st.get("StartedAt"), "health": (st.get("Health") or {}).get("Status"),
        "image": (info.get("Config") or {}).get("Image"),
        "type": env.get("TYPE", "VANILLA"), "version": env.get("VERSION", ""),
        "loader_version": env.get("NEOFORGE_VERSION") or env.get("FORGE_VERSION") or env.get("FABRIC_LOADER_VERSION") or "",
        "memory": env.get("MEMORY", ""), "data_dir": _data_dir(info), "ports": ports,
        "compose_dir": labels.get("com.docker.compose.project.working_dir"),
        "compose_file": (labels.get("com.docker.compose.project.config_files") or "").split(",")[0] or None,
    }


def _servers() -> list[dict]:
    with _docker() as c:
        r = c.get("/containers/json", params={"all": 1})
        r.raise_for_status()
        out = []
        for x in r.json():
            if _is_mc(x):
                info = c.get(f"/containers/{x['Id']}/json").json()
                out.append(_summary(info))
    return sorted(out, key=lambda s: s["name"])


def _server(name: str) -> dict:
    """El servidor pedido, solo si es uno de los detectados (nunca otro contenedor)."""
    with _docker() as c:
        info = _inspect(c, name)
    cfg = info.get("Config") or {}
    if not _is_mc({"Image": cfg.get("Image"), "Labels": cfg.get("Labels")}):
        bad(f"{name} no es un servidor de Minecraft", 404)
    s = _summary(info)
    if not s["data_dir"]:
        bad(f"{name} no tiene una carpeta montada en /data", 409)
    s["root"] = os.path.realpath(host.host_path(s["data_dir"]))
    return s


def _path(s: dict, *parts: str) -> str:
    """Ruta dentro de la carpeta del servidor; nunca fuera (symlinks incluidos)."""
    p = os.path.realpath(os.path.join(s["root"], *parts))
    if p != s["root"] and not p.startswith(s["root"] + os.sep):
        bad("Ruta fuera de la carpeta del servidor", 403)
    return p


# ------------------------------------------------------------------- RCON
def _exec(name: str, cmd: list[str], timeout: float = 15) -> tuple[int, str]:
    """Ejecuta un programa fijo dentro del contenedor del servidor (sin shell)."""
    with _docker() as c:
        c.timeout = timeout
        info = _inspect(c, name)
        if not (info.get("State") or {}).get("Running"):
            bad("El servidor está parado", 409)
        r = c.post(f"/containers/{info['Id']}/exec", json={
            "Cmd": cmd, "AttachStdout": True, "AttachStderr": True, "Tty": False})
        if r.status_code >= 400:
            bad(r.json().get("message", r.text), r.status_code)
        eid = r.json()["Id"]
        out = c.post(f"/exec/{eid}/start", json={"Detach": False, "Tty": False}).content
        code = c.get(f"/exec/{eid}/json").json().get("ExitCode") or 0
    return code, _demux(out)


def rcon(name: str, command: str, timeout: float = 15) -> str:
    """Un comando del juego por `rcon-cli` dentro del contenedor.

    Ojo: varias conexiones RCON a la vez pueden mezclar respuestas, así que se llama en serie.
    """
    if not command or len(command) > 1000 or any(ord(ch) < 32 for ch in command):
        bad("Comando no válido")
    code, out = _exec(name, ["rcon-cli", command], timeout)
    text = clean(out)
    if code:
        bad(text or f"rcon-cli terminó con código {code}", 502)
    return text


def ping(name: str) -> dict:
    """Jugadores conectados con el ping de la lista de servidores (mc-monitor de la imagen de itzg).

    No usa RCON, así que no llena el log; si no está disponible, se pregunta por RCON.
    """
    try:
        code, out = _exec(name, ["mc-monitor", "status", "--json", "--timeout", "5s"], 10)
        if code == 0:
            info = json.loads(out.strip().splitlines()[-1]).get("server_info") or {}
            pl = info.get("players") or {}
            sample = [p for p in (pl.get("Sample") or pl.get("sample") or []) if PLAYER_RE.match(str(p.get("name", "")))]
            if len(sample) >= int(pl.get("online") or 0):  # la muestra trae como mucho 12
                return {"online": int(pl.get("online") or 0), "max": pl.get("max"),
                        "names": [p["name"] for p in sample], "uuids": {p["name"]: p.get("id") for p in sample}}
    except (ValueError, IndexError, KeyError, TypeError):
        pass
    return {**parse_list(rcon(name, "list")), "uuids": {}}


def _demux(data: bytes) -> str:
    out, i = [], 0
    while i + 8 <= len(data) and data[i] in (0, 1, 2) and data[i + 1:i + 4] == b"\0\0\0":
        size = int.from_bytes(data[i + 4:i + 8], "big")
        out.append(data[i + 8:i + 8 + size])
        i += 8 + size
    return (b"".join(out) if out else data).decode("utf-8", "replace")


def clean(text: str) -> str:
    return "\n".join(ln.rstrip() for ln in ANSI_RE.sub("", text).splitlines() if ln.strip()).strip()


def parse_list(text: str) -> dict:
    """'There are 3 of a max of 20 players online: A, B, C' -> {online, max, names}."""
    m = re.search(r"There are (\d+) of a max(?: of)? (\d+) players online:?\s*(.*)", text, re.S)
    if not m:
        return {"online": None, "max": None, "names": []}
    names = [n.strip() for n in m.group(3).replace("\n", ",").split(",") if PLAYER_RE.match(n.strip())]
    return {"online": int(m.group(1)), "max": int(m.group(2)), "names": names}


def parse_tps(text: str) -> list[dict]:
    out = []
    for ln in text.splitlines():
        m = re.match(r"\s*(.+?):\s*([\d.]+)\s*TPS\s*\(([\d.]+)\s*ms/tick\)", ln)
        if m:
            out.append({"dim": m.group(1), "tps": float(m.group(2)), "mspt": float(m.group(3))})
    return out


def parse_entity(text: str, player: str | None = None):
    """'X has the following entity data: 20.0f' -> 20.0 ; listas y textos también.

    Con `player`, solo acepta la respuesta si es de ese jugador.
    """
    if player and not text.strip().startswith(player + " "):
        return None
    line = text.strip().splitlines()[0] if text.strip() else ""
    m = re.search(r"entity data:\s*(.+)$", line)
    if not m:
        return None
    v = m.group(1).strip()
    if v.startswith('"') and v.endswith('"'):
        return v[1:-1]
    if v.startswith("["):
        return [_num(x) for x in v.strip("[]").split(",") if x.strip()]
    return _num(v)


def _num(v: str):
    v = v.strip().rstrip("bsLfdBSFD")
    try:
        return float(v) if "." in v else int(v)
    except ValueError:
        return v


# -------------------------------------------------------------- archivos
def read_properties(path: str) -> dict:
    out = {}
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            for ln in f:
                ln = ln.strip()
                if ln and not ln.startswith(("#", "!")) and "=" in ln:
                    k, _, v = ln.partition("=")
                    k = k.strip()
                    out[k] = "••••••" if k in SECRET_PROPS and v.strip() else v.strip().replace("\\:", ":")
    except FileNotFoundError:
        pass
    return out


def _json(path: str, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _world(s: dict, props: dict) -> str:
    level = props.get("level-name") or "world"
    if "/" in level or level.startswith("."):
        level = "world"
    return _path(s, level)


def _player_dir(world: str) -> str:
    """26.x guarda en world/players/data; versiones anteriores en world/playerdata."""
    new = os.path.join(world, "players", "data")
    return new if os.path.isdir(new) else os.path.join(world, "playerdata")


def _stats_dir(world: str) -> str:
    new = os.path.join(world, "players", "stats")
    return new if os.path.isdir(new) else os.path.join(world, "stats")


def _uuid_str(v) -> str | None:
    if isinstance(v, list) and len(v) == 4:
        h = "".join(f"{x & 0xffffffff:08x}" for x in v)
        return f"{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:]}"
    return None


def item(x: dict | None) -> dict | None:
    if not isinstance(x, dict) or not x.get("id"):
        return None
    comp = x.get("components") or x.get("tag") or {}
    ench = comp.get("minecraft:enchantments") or {}
    if isinstance(ench, dict) and "levels" in ench:  # formato 1.20.5-1.21.4
        ench = ench["levels"]
    name = comp.get("minecraft:custom_name")
    if isinstance(name, dict):
        name = name.get("text")
    return {"id": str(x["id"]), "count": int(x.get("count", x.get("Count", 1)) or 1),
            "slot": x.get("Slot"), "damage": comp.get("minecraft:damage"),
            "name": name if isinstance(name, str) else None,
            "ench": ench if isinstance(ench, dict) else {}}


GAMETYPE = {0: "survival", 1: "creative", 2: "adventure", 3: "spectator"}


def player_from_nbt(d: dict) -> dict:
    eq = d.get("equipment") or {}
    inv = [i for i in (item(x) for x in d.get("Inventory") or []) if i]
    armor = {k: item(eq.get(k)) for k in ("head", "chest", "legs", "feet", "offhand")}
    if not eq:  # formato anterior a 1.21.5: armadura en slots 100-103, mano izquierda en -106
        slots = {100: "feet", 101: "legs", 102: "chest", 103: "head", -106: "offhand"}
        for i in inv:
            if i["slot"] in slots:
                armor[slots[i["slot"]]] = i
        inv = [i for i in inv if i["slot"] not in slots]
    curios = []
    att = d.get("neoforge:attachments") or d.get("ForgeCaps") or {}
    for v in (att.get("curios:inventory") or {}).values() if isinstance(att.get("curios:inventory"), dict) else []:
        curios.extend(_find_items(v))
    pos = d.get("Pos") or []
    return {
        "health": round(float(d.get("Health", 0)), 1), "food": d.get("foodLevel"),
        "saturation": round(float(d.get("foodSaturationLevel", 0)), 1),
        "xp_level": d.get("XpLevel"), "xp_progress": round(float(d.get("XpP", 0)), 3), "xp_total": d.get("XpTotal"),
        "pos": [round(float(p), 1) for p in pos[:3]] if len(pos) >= 3 else None,
        "dimension": d.get("Dimension"), "gamemode": GAMETYPE.get(d.get("playerGameType"), d.get("playerGameType")),
        "selected": d.get("SelectedItemSlot"), "air": d.get("Air"), "fire": d.get("Fire"),
        "inventory": inv, "armor": armor,
        "ender": [i for i in (item(x) for x in d.get("EnderItems") or []) if i],
        "curios": curios[:54],
        "flying": bool((d.get("abilities") or {}).get("flying")),
        "last_death": (d.get("LastDeathLocation") or {}).get("dimension"),
    }


def _find_items(v, depth: int = 0) -> list:
    """Los mods guardan objetos en estructuras distintas: busca diccionarios con id+count."""
    if depth > 8:
        return []
    if isinstance(v, dict):
        if isinstance(v.get("id"), str) and ("count" in v or "Count" in v):
            it = item(v)
            return [it] if it else []
        return [i for x in v.values() for i in _find_items(x, depth + 1)]
    if isinstance(v, list):
        return [i for x in v for i in _find_items(x, depth + 1)]
    return []


STAT_KEYS = {"play_time": "minecraft:play_time", "deaths": "minecraft:deaths", "mob_kills": "minecraft:mob_kills",
             "player_kills": "minecraft:player_kills", "jumps": "minecraft:jump", "damage_dealt": "minecraft:damage_dealt",
             "damage_taken": "minecraft:damage_taken", "walk": "minecraft:walk_one_cm", "sleep": "minecraft:sleep_in_bed",
             "last_death": "minecraft:time_since_death"}


def read_stats(path: str) -> dict:
    custom = ((_json(path, {}) or {}).get("stats") or {}).get("minecraft:custom") or {}
    return {k: custom.get(v) for k, v in STAT_KEYS.items() if custom.get(v) is not None}


# ------------------------------------------------------------------- mods
_hash_cache: dict[str, tuple[float, int, str, str]] = {}


def _hashes(path: str) -> tuple[str, str]:
    st = os.stat(path)
    hit = _hash_cache.get(path)
    if hit and hit[0] == st.st_mtime and hit[1] == st.st_size:
        return hit[2], hit[3]
    s1, s512 = hashlib.sha1(), hashlib.sha512()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            s1.update(chunk)
            s512.update(chunk)
    _hash_cache[path] = (st.st_mtime, st.st_size, s1.hexdigest(), s512.hexdigest())
    return s1.hexdigest(), s512.hexdigest()


def mod_meta(path: str) -> dict:
    """Lee neoforge.mods.toml / mods.toml / fabric.mod.json de un .jar (sin ejecutar nada)."""
    meta: dict = {}
    try:
        with zipfile.ZipFile(path) as z:
            names = set(z.namelist())
            manifest = ""
            if "META-INF/MANIFEST.MF" in names and z.getinfo("META-INF/MANIFEST.MF").file_size < 65536:
                manifest = z.read("META-INF/MANIFEST.MF").decode("utf-8", "replace")
            for toml_name in ("META-INF/neoforge.mods.toml", "META-INF/mods.toml"):
                if toml_name in names and z.getinfo(toml_name).file_size < 512 * 1024:
                    data = tomllib.loads(z.read(toml_name).decode("utf-8", "replace"))
                    mods = data.get("mods") or [{}]
                    m = mods[0]
                    meta = {"id": m.get("modId"), "name": m.get("displayName"), "version": m.get("version"),
                            "description": (m.get("description") or "").strip()[:400],
                            "authors": m.get("authors"), "url": m.get("displayURL"),
                            "issues": data.get("issueTrackerURL"), "license": data.get("license"),
                            "extra_ids": [x.get("modId") for x in mods[1:] if x.get("modId")]}
                    break
            else:
                if "fabric.mod.json" in names and z.getinfo("fabric.mod.json").file_size < 512 * 1024:
                    m = json.loads(z.read("fabric.mod.json").decode("utf-8", "replace"))
                    meta = {"id": m.get("id"), "name": m.get("name"), "version": m.get("version"),
                            "description": (m.get("description") or "")[:400], "authors": m.get("authors")}
            v = str(meta.get("version") or "")
            if "${" in v or not v:
                mv = re.search(r"^Implementation-Version:\s*(.+)$", manifest, re.M)
                meta["version"] = mv.group(1).strip() if mv else None
            if isinstance(meta.get("authors"), list):
                meta["authors"] = ", ".join(a if isinstance(a, str) else str(a.get("name", "")) for a in meta["authors"])
    except (zipfile.BadZipFile, OSError, ValueError, KeyError, tomllib.TOMLDecodeError) as e:
        meta["error"] = f"No se pudo leer: {e.__class__.__name__}"
    return meta


def list_mods(mods_dir: str) -> list[dict]:
    out = []
    if not os.path.isdir(mods_dir):
        return out
    for fn in sorted(os.listdir(mods_dir), key=str.lower):
        p = os.path.join(mods_dir, fn)
        if not JAR_RE.match(fn) or not os.path.isfile(p) or os.path.islink(p):
            continue
        sha1, sha512 = _hashes(p)
        out.append({"file": fn, "enabled": not fn.endswith(".disabled"), "size": os.path.getsize(p),
                    "mtime": os.path.getmtime(p), "sha1": sha1, "sha512": sha512, **mod_meta(p)})
    return out


# ---------------------------------------------------------------- lectura
@router.get("/servers")
def servers():
    return {"servers": _servers()}


@router.get("/status")
def status(name: str, tps: bool = False):
    s = _server(name)
    props = read_properties(_path(s, "server.properties"))
    world = _world(s, props)
    cache = {e.get("uuid"): e.get("name") for e in _json(_path(s, "usercache.json"), []) if isinstance(e, dict)}
    ops = {e.get("uuid"): e.get("level") for e in _json(_path(s, "ops.json"), []) if isinstance(e, dict)}
    white = {e.get("uuid") for e in _json(_path(s, "whitelist.json"), []) if isinstance(e, dict)}
    bans = [{"name": e.get("name"), "uuid": e.get("uuid"), "reason": e.get("reason"), "created": e.get("created"),
             "source": e.get("source")} for e in _json(_path(s, "banned-players.json"), []) if isinstance(e, dict)]
    banned_ips = len(_json(_path(s, "banned-ips.json"), []) or [])
    live: dict = {"online": None, "max": None, "names": [], "tps": None, "error": None}
    if s["running"]:
        try:
            p = ping(name)
            live.update({k: p[k] for k in ("online", "max", "names")})
            cache.update({u: n for n, u in p["uuids"].items() if u})
        except Exception as e:  # noqa: BLE001 - se muestra en la UI
            live["error"] = getattr(e, "detail", str(e))
        if tps and not live["error"]:  # por RCON: cada consulta deja dos líneas en el log del servidor
            try:
                live["tps"] = parse_tps(rcon(name, "neoforge tps" if s["type"].upper() == "NEOFORGE" else "forge tps"))
            except Exception:  # noqa: BLE001 - vanilla no tiene /forge tps
                live["tps"] = []
    online = set(live["names"])
    players = []
    pdir, sdir = _player_dir(world), _stats_dir(world)
    seen = set()
    if os.path.isdir(pdir):
        for fn in os.listdir(pdir):
            uid = fn[:-4]
            if not fn.endswith(".dat") or not UUID_RE.match(uid):
                continue
            seen.add(uid)
            pname = cache.get(uid)
            p = {"uuid": uid, "name": pname, "online": pname in online, "op": ops.get(uid),
                 "whitelisted": uid in white, "seen": os.path.getmtime(os.path.join(pdir, fn))}
            try:
                d = player_from_nbt(nbt.load(os.path.join(pdir, fn)))
                p.update({k: d[k] for k in ("health", "food", "xp_level", "dimension", "gamemode", "pos")})
            except (OSError, nbt.NBTError) as e:
                p["error"] = str(e)
            st = read_stats(os.path.join(sdir, uid + ".json"))
            p["play_time"] = st.get("play_time")
            p["deaths"] = st.get("deaths")
            players.append(p)
    for n in online:  # recién llegados que aún no tienen .dat
        if n not in {p["name"] for p in players}:
            players.append({"uuid": None, "name": n, "online": True})
    return {**{k: v for k, v in s.items() if k != "root"}, "properties": props, "live": live,
            "players": sorted(players, key=lambda p: (not p["online"], (p["name"] or "~").lower())),
            "bans": bans, "banned_ips": banned_ips, "ops": len(ops), "whitelist": len(white),
            "mods_dir": os.path.isdir(_path(s, "mods"))}


@router.get("/player")
def player(name: str, uuid: str):
    if not UUID_RE.match(uuid):
        bad("UUID no válido")
    s = _server(name)
    props = read_properties(_path(s, "server.properties"))
    world = _world(s, props)
    path = os.path.join(_player_dir(world), uuid + ".dat")
    if not os.path.isfile(path):
        bad("Ese jugador no tiene datos guardados todavía", 404)
    try:
        d = player_from_nbt(nbt.load(path))
    except nbt.NBTError as e:
        bad(f"No se pudo leer el jugador: {e}", 500)
    cache = {e.get("uuid"): e.get("name") for e in _json(_path(s, "usercache.json"), []) if isinstance(e, dict)}
    pname = cache.get(uuid)
    d.update(uuid=uuid, name=pname, saved=os.path.getmtime(path),
             stats=read_stats(os.path.join(_stats_dir(world), uuid + ".json")), live=False)
    # si está conectado, lo que cambia rápido se pide en vivo (el .dat se guarda cada ~5 min)
    if s["running"] and pname and PLAYER_RE.match(pname):
        try:
            if pname in ping(name)["names"]:
                fields = {"health": "Health", "food": "foodLevel", "xp_level": "XpLevel", "pos": "Pos",
                          "dimension": "Dimension", "gamemode": "playerGameType"}
                for k, field in fields.items():  # en serie: RCON en paralelo mezcla respuestas
                    try:
                        v = parse_entity(rcon(name, f"data get entity {pname} {field}"), pname)
                    except Exception:  # noqa: BLE001 - se queda el dato guardado
                        continue
                    if v is None:
                        continue
                    if k == "pos" and isinstance(v, list):
                        v = [round(float(x), 1) for x in v[:3]]
                    if k == "gamemode":
                        v = GAMETYPE.get(v, v)
                    if k == "health":
                        v = round(float(v), 1)
                    d[k] = v
                d["live"] = True
        except Exception:  # noqa: BLE001 - sin RCON se muestra lo guardado
            pass
    return d


@router.get("/mods")
def mods(name: str):
    s = _server(name)
    return {"mods": list_mods(_path(s, "mods")), "type": s["type"], "version": s["version"],
            "loader_version": s["loader_version"]}


@router.get("/log", response_class=PlainTextResponse)
def log(name: str, lines: int = 300):
    lines = min(max(lines, 20), 3000)
    s = _server(name)
    path = _path(s, "logs", "latest.log")
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - lines * 400))
            data = f.read().decode("utf-8", "replace")
    except FileNotFoundError:
        return ""
    return "\n".join(data.splitlines()[-lines:])


# ---------------------------------------------------------------- acciones
class Cmd(BaseModel):
    name: str
    action: str
    player: str | None = None
    value: str | None = None


def _msg(v: str | None, maxlen: int = 200) -> str:
    v = re.sub(r"[\x00-\x1f\x7f]", " ", (v or "")).strip()
    if not v:
        bad("Falta el texto")
    return v[:maxlen]


def _player(p: str | None) -> str:
    if not p or not PLAYER_RE.match(p):
        bad("Nombre de jugador no válido")
    return p


def _choice(v: str | None, opts: tuple) -> str:
    if v not in opts:
        bad(f"Valor no válido (permitidos: {', '.join(opts)})")
    return v


# acción -> función que construye el comando con valores ya validados
ACTIONS = {
    "say": lambda c: f"say {_msg(c.value)}",
    "save": lambda c: "save-all",
    "kick": lambda c: f"kick {_player(c.player)}" + (f" {_msg(c.value)}" if c.value else ""),
    "ban": lambda c: f"ban {_player(c.player)}" + (f" {_msg(c.value)}" if c.value else ""),
    "pardon": lambda c: f"pardon {_player(c.player)}",
    "op": lambda c: f"op {_player(c.player)}",
    "deop": lambda c: f"deop {_player(c.player)}",
    "whitelist_add": lambda c: f"whitelist add {_player(c.player)}",
    "whitelist_remove": lambda c: f"whitelist remove {_player(c.player)}",
    "whitelist_on": lambda c: "whitelist on",
    "whitelist_off": lambda c: "whitelist off",
    "gamemode": lambda c: f"gamemode {_choice(c.value, GAMEMODES)} {_player(c.player)}",
    "heal": lambda c: f"effect give {_player(c.player)} minecraft:instant_health 1 10 true",
    "feed": lambda c: f"effect give {_player(c.player)} minecraft:saturation 1 20 true",
    "time": lambda c: f"time set {_choice(c.value, TIMES)}",
    "weather": lambda c: f"weather {_choice(c.value, WEATHER)}",
    "difficulty": lambda c: f"difficulty {_choice(c.value, DIFFICULTIES)}",
}


def build(c: Cmd) -> str:
    fn = ACTIONS.get(c.action)
    if not fn:
        bad(f"Acción no permitida: {c.action}")
    return fn(c)


@router.post("/cmd")
def cmd(c: Cmd):
    _server(c.name)
    return {"ok": True, "output": rcon(c.name, build(c))}


class Console(BaseModel):
    name: str
    command: str


@router.post("/console")
def console(c: Console):
    """Comando del juego tal cual (como en la consola del servidor). Solo una línea."""
    command = c.command.strip().lstrip("/")
    if not command or len(command) > 1000 or re.search(r"[\x00-\x1f\x7f]", command):
        bad("Comando no válido (una sola línea, sin caracteres de control)")
    _server(c.name)
    return {"ok": True, "output": rcon(c.name, command)}


class ModToggle(BaseModel):
    name: str
    file: str
    enabled: bool


@router.post("/mod-toggle")
def mod_toggle(m: ModToggle):
    if not JAR_RE.match(m.file) or "/" in m.file or m.file.startswith("."):
        bad("Nombre de mod no válido")
    s = _server(m.name)
    mods_dir = _path(s, "mods")
    src = _path(s, "mods", m.file)
    if os.path.dirname(src) != mods_dir or not os.path.isfile(src) or os.path.islink(src):
        bad("Ese mod no existe", 404)
    base = m.file[:-len(".disabled")] if m.file.endswith(".disabled") else m.file
    dst = os.path.join(mods_dir, base if m.enabled else base + ".disabled")
    if dst == src:
        return {"ok": True, "note": "ya estaba así", "file": m.file}
    if os.path.exists(dst):
        bad(f"Ya existe {os.path.basename(dst)}", 409)
    os.rename(src, dst)
    return {"ok": True, "file": os.path.basename(dst)}


class Power(BaseModel):
    name: str
    op: str


@router.post("/power")
def power(p: Power):
    if p.op not in ("start", "stop", "restart"):
        bad("Operación no permitida")
    s = _server(p.name)
    if p.op in ("stop", "restart") and s["running"]:
        try:  # guarda el mundo antes; si RCON falla, el contenedor guarda igualmente al pararse
            rcon(p.name, "save-all flush", timeout=60)
        except Exception:  # noqa: BLE001
            pass
    with _docker() as c:
        c.timeout = 120
        info = _inspect(c, p.name)
        r = c.post(f"/containers/{info['Id']}/{p.op}", params={"t": 60} if p.op != "start" else None)
        if r.status_code == 304:
            return {"ok": True, "note": "ya estaba en ese estado"}
        if r.status_code >= 400:
            bad(r.json().get("message", r.text), r.status_code)
    return {"ok": True}
