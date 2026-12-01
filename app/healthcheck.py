"""Healthcheck de Docker para los tres modos (hub/agent por HTTP, executor por socket unix)."""
import os
import socket
import sys
import urllib.request

try:
    if os.environ.get("MODE") == "executor":
        s = socket.socket(socket.AF_UNIX)
        s.settimeout(4)
        s.connect(os.environ.get("EXECUTOR_SOCK", "/run/homelab/executor.sock"))
        s.sendall(b"GET /x/ping HTTP/1.0\r\nHost: executor\r\n\r\n")
        ok = s.recv(64).startswith(b"HTTP/1.1 200")
    else:
        url = f"http://{os.environ['BIND']}:{os.environ['PORT']}/api/health"
        ok = urllib.request.urlopen(url, timeout=4).status == 200
except Exception:  # noqa: BLE001
    ok = False
sys.exit(0 if ok else 1)
