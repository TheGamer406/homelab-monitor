"""Punto de entrada del ejecutor: `uvicorn executor.server:app --uds ...`."""
from .app import app, register  # noqa: F401

# Cada módulo de gestión se registra aquí (ver ROADMAP.md).
