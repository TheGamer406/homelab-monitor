"""Ejecuta comandos en el host desde el contenedor del ejecutor.

El contenedor corre con `pid: host` y `privileged`, así que `nsenter -t 1` entra en los
namespaces del PID 1 del host. Los comandos se pasan como lista (nunca por shell) y cada
módulo valida sus argumentos antes de llamar aquí.
"""
from __future__ import annotations

import os
import subprocess

HOST_ROOT = os.environ.get("HOST_ROOT", "/host").rstrip("/")
NSENTER = ["nsenter", "-t", "1", "-m", "-u", "-i", "-n", "-p", "--"]


class HostError(Exception):
    pass


def run(cmd: list[str], timeout: float = 20, check: bool = True) -> str:
    try:
        r = subprocess.run(NSENTER + cmd, capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError as e:
        raise HostError("nsenter no está disponible") from e
    except subprocess.TimeoutExpired as e:
        raise HostError(f"'{cmd[0]}' tardó más de {timeout:.0f}s") from e
    if check and r.returncode != 0:
        msg = (r.stderr or r.stdout).strip() or f"código {r.returncode}"
        if "nsenter" in msg and ("Operation not permitted" in msg or "Permission denied" in msg):
            msg = "El ejecutor no tiene privilegios sobre el host (¿falta privileged/pid: host?)"
        raise HostError(msg)
    return r.stdout


def can_enter_host() -> bool:
    try:
        run(["true"], timeout=5)
        return True
    except HostError:
        return False


def host_path(p: str) -> str:
    """Ruta del host vista desde el contenedor (montado en HOST_ROOT)."""
    return HOST_ROOT + "/" + p.lstrip("/")
