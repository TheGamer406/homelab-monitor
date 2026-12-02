"""Comprobación de actualizaciones de mods (Modrinth) y del loader (NeoForge), desde el hub.

El ejecutor no tiene red, así que él calcula los hashes de los .jar y el hub pregunta a
Modrinth por esos hashes. A Modrinth solo le llegan hashes de archivos públicos, la versión
del juego y el loader: nada del servidor ni de los jugadores.
"""
from __future__ import annotations

import json
import re
import time
import xml.etree.ElementTree as ET

import httpx

MODRINTH = "https://api.modrinth.com/v2"
NEOFORGE_MAVEN = "https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml"
UA = {"User-Agent": "homelab-monitor/1.0 (self-hosted panel)"}
SHA1_RE = re.compile(r"^[0-9a-f]{40}$")
VERSION_RE = re.compile(r"^[0-9A-Za-z._+-]{1,40}$")
LOADERS = {"neoforge", "forge", "fabric", "quilt"}
TTL = 1800
_cache: dict[str, tuple[float, object]] = {}


class MCError(Exception):
    pass


async def _req(method: str, url: str, **kw):
    try:
        async with httpx.AsyncClient(timeout=20, headers=UA) as c:
            r = await c.request(method, url, **kw)
    except httpx.HTTPError as e:
        raise MCError(f"No se pudo contactar con {url.split('/')[2]}: {e.__class__.__name__}") from e
    if r.status_code >= 400:
        raise MCError(f"{url.split('/')[2]} respondió {r.status_code}")
    return r


async def _cached(key: str, fn):
    if (hit := _cache.get(key)) and time.time() - hit[0] < TTL:
        return hit[1]
    v = await fn()
    _cache[key] = (time.time(), v)
    return v


async def neoforge_latest(mc_version: str) -> str | None:
    """Última NeoForge para esa versión del juego (26.3 -> 26.3.x.y; 1.21.1 -> 21.1.x)."""
    async def fetch():
        r = await _req("GET", NEOFORGE_MAVEN)
        return [v.text for v in ET.fromstring(r.text).iter("version") if v.text]
    versions = await _cached("neoforge", fetch)
    prefix = mc_version[2:] if mc_version.startswith("1.") else mc_version
    match = [v for v in versions if v.startswith(prefix + ".") and "beta" not in v and "alpha" not in v]
    return match[-1] if match else None


async def check(hashes: list[str], loader: str, game_version: str) -> dict:
    hashes = sorted({h.lower() for h in hashes if isinstance(h, str) and SHA1_RE.match(h.lower())})[:500]
    loader = loader.lower()
    if loader not in LOADERS:
        loader = "neoforge"
    if not VERSION_RE.match(game_version or ""):
        raise MCError("Versión del juego no válida")
    key = f"mods:{loader}:{game_version}:{hash(tuple(hashes))}"

    async def fetch():
        out: dict = {"mods": {}, "projects": {}}
        if not hashes:
            return out
        cur = (await _req("POST", f"{MODRINTH}/version_files",
                          json={"hashes": hashes, "algorithm": "sha1"})).json()
        upd = (await _req("POST", f"{MODRINTH}/version_files/update",
                          json={"hashes": hashes, "algorithm": "sha1", "loaders": [loader],
                                "game_versions": [game_version]})).json()
        pids = sorted({v["project_id"] for v in cur.values()})
        if pids:
            projs = (await _req("GET", f"{MODRINTH}/projects", params={"ids": json.dumps(pids)})).json()
            out["projects"] = {p["id"]: {"slug": p.get("slug"), "title": p.get("title"), "icon": p.get("icon_url"),
                                         "client": p.get("client_side"), "server": p.get("server_side")}
                               for p in projs}
        for h in hashes:
            c, u = cur.get(h), upd.get(h)
            if not c:
                out["mods"][h] = {"found": False}
                continue
            newer = bool(u and u["id"] != c["id"] and u.get("date_published", "") > c.get("date_published", ""))
            out["mods"][h] = {
                "found": True, "project": c["project_id"], "current": c.get("version_number"),
                "current_date": c.get("date_published"),
                "latest": u.get("version_number") if u else None, "latest_date": u.get("date_published") if u else None,
                "latest_type": u.get("version_type") if u else None,
                "latest_file": (u.get("files") or [{}])[0].get("filename") if u else None,
                "changelog_url": f"https://modrinth.com/mod/{c['project_id']}/version/{u['id']}" if u else None,
                "update": newer,
            }
        return out

    result = await _cached(key, fetch)
    loader_latest = None
    if loader == "neoforge":
        try:
            loader_latest = await neoforge_latest(game_version)
        except MCError:
            pass
    return {**result, "loader_latest": loader_latest, "checked": time.time()}
