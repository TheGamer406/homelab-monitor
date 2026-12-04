"""Punto de entrada del ejecutor: `uvicorn executor.server:app --uds ...`."""
from . import ai_ops, docker_ops, files_ops, firewall_ops, mc_ops, systemd_ops
from .app import app, register  # noqa: F401

# Cada módulo de gestión se registra aquí (ver ROADMAP.md).
register("docker", docker_ops.router)
register("files", files_ops.router)
register("systemd", systemd_ops.router)
register("fw", firewall_ops.router)
register("mc", mc_ops.router)
register("ai", ai_ops.router)
