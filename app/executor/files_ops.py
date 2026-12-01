"""Gestor de archivos restringido a las carpetas de FILE_ROOTS.

Las rutas que llegan son rutas del HOST (p. ej. /home/ana/fotos). El host está montado en
HOST_ROOT, así que los symlinks absolutos hay que resolverlos contra HOST_ROOT y no contra
la raíz del contenedor: lo hacemos a mano en `host_realpath`. Después se comprueba que la
ruta final queda dentro de alguna raíz permitida.
"""
from __future__ import annotations

import hashlib
import os
import shutil
import stat
import time

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel

from .app import USER_ROOTS, bad
from .host import HOST_ROOT

router = APIRouter()
ROOTS = [r.rstrip("/") or "/" for r in os.environ.get("FILE_ROOTS", "/home,/srv").split(",") if r.strip()]
MAX_LINKS = 40


def host_realpath(p: str) -> str:
    """realpath de una ruta del host, resolviendo symlinks dentro de HOST_ROOT."""
    if not p.startswith("/") or "\x00" in p:
        bad("Ruta no válida")
    parts = [x for x in p.split("/") if x not in ("", ".")]
    resolved: list[str] = []
    links = 0
    while parts:
        part = parts.pop(0)
        if part == "..":
            if resolved:
                resolved.pop()
            continue
        cand = resolved + [part]
        full = HOST_ROOT + "/" + "/".join(cand)
        if os.path.islink(full):
            links += 1
            if links > MAX_LINKS:
                bad("Demasiados enlaces simbólicos")
            target = os.readlink(full)
            if target.startswith("/"):
                resolved = []
            parts = [x for x in target.split("/") if x not in ("", ".")] + parts
        else:
            resolved = cand
    return "/" + "/".join(resolved)


def _inside(path: str, root: str) -> bool:
    return path == root or path.startswith(root.rstrip("/") + "/")


def _roots() -> list[str]:
    allowed = [r for r in (host_realpath(x) for x in ROOTS) if os.path.isdir(HOST_ROOT + r)]
    user = USER_ROOTS.get()
    if user is None:
        return allowed
    # la persona solo ve sus carpetas, y solo si caen dentro de las permitidas en este nodo
    mine = [host_realpath(x) for x in user if x.startswith("/")]
    return [r for r in mine if any(_inside(r, a) for a in allowed) and os.path.isdir(HOST_ROOT + r)]


def _root_of(real: str) -> str | None:
    for r in _roots():
        if _inside(real, r):
            return r
    return None


def resolve(p: str) -> tuple[str, str]:
    """Devuelve (ruta_host_real, raíz). Falla si queda fuera de las raíces."""
    real = host_realpath(p)
    root = _root_of(real)
    if not root:
        bad("Esa ruta está fuera de las carpetas permitidas", 403)
    return real, root


def cpath(host: str) -> str:
    return HOST_ROOT + host


def check_name(name: str) -> str:
    name = (name or "").strip()
    if not name or name in (".", "..") or "/" in name or "\x00" in name or len(name.encode()) > 255:
        bad("Nombre no válido")
    return name


_ids: dict[str, tuple[float, dict[int, str]]] = {}


def _idmap(kind: str) -> dict[int, str]:
    hit = _ids.get(kind)
    if hit and time.time() - hit[0] < 60:
        return hit[1]
    m = {}
    try:
        with open(cpath(f"/etc/{kind}")) as f:
            for line in f:
                p = line.split(":")
                if len(p) > 2 and p[2].isdigit():
                    m[int(p[2])] = p[0]
    except OSError:
        pass
    _ids[kind] = (time.time(), m)
    return m


def _inherit_owner(target: str, parent: str) -> None:
    """Lo creado por el ejecutor (root) pasa a ser del dueño de la carpeta donde está."""
    try:
        st = os.stat(cpath(parent))
        os.chown(cpath(target), st.st_uid, st.st_gid)
    except OSError:
        pass


def _entry(name: str, host_dir: str) -> dict:
    full = cpath(os.path.join(host_dir, name))
    try:
        lst = os.lstat(full)
    except OSError:
        return {"name": name, "type": "other"}
    is_link = stat.S_ISLNK(lst.st_mode)
    st, outside = lst, False
    if is_link:
        # el destino se resuelve como ruta del host, no del contenedor
        real = host_realpath(os.path.join(host_dir, name))
        outside = _root_of(real) is None
        try:
            st = os.stat(cpath(real))
        except OSError:
            st = lst  # enlace roto
    kind = "dir" if stat.S_ISDIR(st.st_mode) else "file" if stat.S_ISREG(st.st_mode) else "other"
    return {
        "name": name, "type": kind, "link": is_link, "outside": outside,
        "size": st.st_size if kind == "file" else None,
        "mtime": st.st_mtime, "mode": stat.filemode(st.st_mode),
        "owner": _idmap("passwd").get(st.st_uid, str(st.st_uid)),
        "group": _idmap("group").get(st.st_gid, str(st.st_gid)),
    }


@router.get("/roots")
def roots():
    return {"roots": _roots()}


@router.get("/list")
def list_dir(path: str):
    real, root = resolve(path)
    full = cpath(real)
    if not os.path.isdir(full):
        bad("No es una carpeta", 404)
    try:
        names = os.listdir(full)
    except PermissionError:
        bad("Sin permiso para leer esta carpeta", 403)
    entries = [_entry(n, real) for n in names]
    entries.sort(key=lambda e: (e["type"] != "dir", e["name"].lower()))
    du = shutil.disk_usage(full)
    return {"path": real, "root": root, "parent": None if real == root else os.path.dirname(real),
            "entries": entries, "free": du.free, "total": du.total}


@router.get("/download")
def download(path: str):
    real, _ = resolve(path)
    if not os.path.isfile(cpath(real)):
        bad("No es un archivo", 404)
    return FileResponse(cpath(real), filename=os.path.basename(real), media_type="application/octet-stream")


@router.post("/upload")
async def upload(request: Request, dir: str, name: str, overwrite: bool = False):  # noqa: A002
    real_dir, _ = resolve(dir)
    if not os.path.isdir(cpath(real_dir)):
        bad("La carpeta de destino no existe", 404)
    name = check_name(name)
    target = os.path.join(real_dir, name)
    if os.path.lexists(cpath(target)):
        if not overwrite:
            bad(f"Ya existe «{name}»", 409)
        if os.path.isdir(cpath(target)) or os.path.islink(cpath(target)):
            bad("Ya existe una carpeta o enlace con ese nombre", 409)
    tmp = cpath(os.path.join(real_dir, f".{name}.{os.getpid()}.part"))
    size = 0
    try:
        with open(tmp, "wb") as f:
            async for chunk in request.stream():
                f.write(chunk)
                size += len(chunk)
        os.replace(tmp, cpath(target))
    except OSError as e:
        bad(f"No se pudo guardar: {e.strerror}", 500)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    _inherit_owner(target, real_dir)
    return {"ok": True, "path": target, "size": size}


class NewDir(BaseModel):
    path: str
    name: str


@router.post("/mkdir")
def mkdir(d: NewDir):
    parent, _ = resolve(d.path)
    target = os.path.join(parent, check_name(d.name))
    try:
        os.mkdir(cpath(target))
    except FileExistsError:
        bad("Ya existe", 409)
    except OSError as e:
        bad(f"No se pudo crear: {e.strerror}", 500)
    _inherit_owner(target, parent)
    return {"ok": True, "path": target}


class Rename(BaseModel):
    path: str
    name: str


@router.post("/rename")
def rename(r: Rename):
    # el propio elemento puede ser un symlink: resolvemos la carpeta que lo contiene, no el destino
    parent, root = resolve(os.path.dirname(r.path.rstrip("/")) or "/")
    src = os.path.join(parent, os.path.basename(r.path.rstrip("/")))
    if src == root or not _root_of(src):
        bad("No se puede renombrar una carpeta raíz", 403)
    dst = os.path.join(parent, check_name(r.name))
    if not os.path.lexists(cpath(src)):
        bad("No existe", 404)
    if os.path.lexists(cpath(dst)):
        bad(f"Ya existe «{r.name}»", 409)
    os.rename(cpath(src), cpath(dst))
    return {"ok": True, "path": dst}


class Target(BaseModel):
    path: str


@router.post("/delete")
def delete(t: Target):
    parent, _ = resolve(os.path.dirname(t.path.rstrip("/")) or "/")
    target = os.path.join(parent, os.path.basename(t.path.rstrip("/")))
    if target in _roots() or not _root_of(target) or target == parent:
        bad("No se puede borrar una carpeta raíz", 403)
    full = cpath(target)
    if not os.path.lexists(full):
        bad("No existe", 404)
    try:
        if os.path.isdir(full) and not os.path.islink(full):
            shutil.rmtree(full)
        else:
            os.unlink(full)
    except OSError as e:
        bad(f"No se pudo borrar: {e.strerror}", 500)
    return {"ok": True}


# ------------------------------------------------------------------ editor
MAX_EDIT = 2 * 1024 * 1024  # el editor web no es para archivos enormes


@router.get("/read")
def read_file(path: str):
    real, _ = resolve(path)
    full = cpath(real)
    if not os.path.isfile(full):
        bad("No es un archivo", 404)
    st = os.stat(full)
    if st.st_size > MAX_EDIT:
        bad(f"El archivo pesa {st.st_size // 1024} KB: el editor admite hasta {MAX_EDIT // 1024 // 1024} MB", 413)
    try:
        with open(full, "rb") as f:
            raw = f.read()
    except PermissionError:
        bad("Sin permiso para leer este archivo", 403)
    if b"\x00" in raw[:8192]:
        bad("Parece un archivo binario: descárgalo en lugar de editarlo", 415)
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        bad("El archivo no está en UTF-8: no se puede editar aquí sin estropearlo", 415)
    # "version" = hash del contenido: detecta cambios aunque ocurran en el mismo milisegundo
    return {"path": real, "content": text, "size": st.st_size, "version": hashlib.sha256(raw).hexdigest(),
            "mode": stat.filemode(st.st_mode), "owner": _idmap("passwd").get(st.st_uid, str(st.st_uid)),
            "crlf": "\r\n" in text}


class Write(BaseModel):
    path: str
    content: str
    version: str | None = None   # la que devolvió /read: si el archivo cambió desde entonces, no se pisa
    create: bool = False


@router.post("/write")
def write_file(w: Write):
    data = w.content.encode("utf-8")
    if len(data) > MAX_EDIT:
        bad("El contenido supera el máximo del editor", 413)
    parent, _ = resolve(os.path.dirname(w.path.rstrip("/")) or "/")
    target = os.path.join(parent, check_name(os.path.basename(w.path.rstrip("/"))))
    real, _ = resolve(target)          # si es un enlace, se edita su destino (y debe estar dentro de las raíces)
    full = cpath(real)
    exists = os.path.exists(full)
    if exists and not os.path.isfile(full):
        bad("No es un archivo normal", 400)
    if w.create and exists:
        bad("Ya existe un archivo con ese nombre", 409)
    if not w.create and not exists:
        bad("El archivo ya no existe", 404)
    if exists and w.version is not None and _file_hash(full) != w.version:
        bad("El archivo cambió en el disco desde que lo abriste. Recárgalo para no pisar esos cambios.", 409)
    st = os.stat(full) if exists else os.stat(cpath(os.path.dirname(real)))
    tmp = cpath(os.path.join(os.path.dirname(real), f".{os.path.basename(real)}.{os.getpid()}.edit"))
    try:
        with open(tmp, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        # mismos permisos y dueño que el original (o los de la carpeta, si es nuevo)
        os.chmod(tmp, stat.S_IMODE(st.st_mode) if exists else 0o644)
        os.chown(tmp, st.st_uid, st.st_gid)
        os.replace(tmp, full)
    except OSError as e:
        bad(f"No se pudo guardar: {e.strerror}", 500)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)
    return {"ok": True, "path": real, "size": len(data), "version": hashlib.sha256(data).hexdigest()}


def _file_hash(full: str) -> str:
    h = hashlib.sha256()
    with open(full, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()
