"""Vista "Proyecto": pendientes (automáticos + lista propia), ideas y mapa del código (graphify).

Los pendientes automáticos se calculan en vivo a partir del estado real (configuración, ejecutor,
puertos, alertas), así que se marcan solos cuando se resuelven. La lista propia vive en
data/todo.json. Las ideas se leen de docs/IDEAS.md y el mapa de graphify-out/ (montados en /project).
"""
from __future__ import annotations

import json
import os
import re
import secrets
import threading
import time
from pathlib import Path

PROJECT = Path(os.environ.get("PROJECT_DIR", "/project"))
TODO_FILE = Path(os.environ.get("TODO_FILE", "/data/todo.json"))
_lock = threading.Lock()


# ------------------------------------------------------------- tareas propias
def load_tasks() -> list[dict]:
    try:
        return json.loads(TODO_FILE.read_text())
    except (OSError, ValueError):
        return []


def _save(tasks: list[dict]) -> None:
    TODO_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = TODO_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(tasks, indent=1, ensure_ascii=False))
    tmp.replace(TODO_FILE)


def add_task(text: str, group: str = "") -> dict:
    text = " ".join(str(text or "").split())[:300]
    if not text:
        raise ValueError("Escribe la tarea")
    t = {"id": secrets.token_hex(4), "text": text, "group": str(group or "")[:40], "done": False, "created": time.time()}
    with _lock:
        tasks = load_tasks()
        tasks.append(t)
        _save(tasks)
    return t


def update_task(tid: str, **changes) -> None:
    with _lock:
        tasks = load_tasks()
        t = next((x for x in tasks if x["id"] == tid), None)
        if not t:
            raise ValueError("No existe esa tarea")
        if "done" in changes:
            t["done"] = bool(changes["done"])
            t["done_at"] = time.time() if t["done"] else None
        if changes.get("text"):
            t["text"] = " ".join(str(changes["text"]).split())[:300]
        _save(tasks)


def delete_task(tid: str) -> None:
    with _lock:
        tasks = [x for x in load_tasks() if x["id"] != tid]
        _save(tasks)


# -------------------------------------------------------------------- ideas
def ideas_markdown() -> str | None:
    try:
        return (PROJECT / "docs" / "IDEAS.md").read_text()
    except OSError:
        return None


# -------------------------------------------------------------------- grafo
def graph_info() -> dict:
    out = PROJECT / "graphify-out"
    html, report = out / "graph.html", out / "GRAPH_REPORT.md"
    if not html.exists():
        return {"available": False}
    info: dict = {"available": True, "built": html.stat().st_mtime}
    try:
        rep = report.read_text()
        if m := re.search(r"(\d+) nodes · (\d+) edges · (\d+) communities", rep):
            info.update(nodes=int(m[1]), edges=int(m[2]), communities=int(m[3]))
        if m := re.search(r"Built from commit: `([0-9a-f]+)`", rep):
            info["commit"] = m[1]
        info["hubs"] = re.findall(r"^- (.+)$", rep.split("## Community Hubs", 1)[1].split("\n## ", 1)[0], re.M)[:12] \
            if "## Community Hubs" in rep else []
    except OSError:
        pass
    return info


def graph_html() -> str | None:
    try:
        html = (PROJECT / "graphify-out" / "graph.html").read_text()
    except OSError:
        return None
    # La librería de visualización va incrustada (copia local, sin CDN). No se enlaza a /static porque
    # el mapa corre en un iframe aislado (origen nulo) y la etiqueta pide CORS.
    try:
        lib = (Path(__file__).parent / "static" / "vendor" / "vis-network.min.js").read_text().replace("</script", "<\\/script")
    except OSError:
        return html
    return re.sub(r'<script[^>]*src="https://unpkg\.com/vis-network@[^"]+"[^>]*>\s*</script>',
                  lambda _m: f"<script>{lib}</script>", html, count=1)


# ------------------------------------------------------ pendientes automáticos
def checks(*, snap: dict, executor: dict | None, github_enabled: bool, github_accounts: int,
           resend: bool, mail_cfg: dict, public_url: str, agent_token: str, remotes: int,
           fw: dict | None) -> list[dict]:
    """Cada check: id, group, title, ok (True/False/None = opcional), detail, how."""
    c: list[dict] = []

    def add(id_, group, title, ok, detail="", how=""):
        c.append({"id": id_, "group": group, "title": title, "ok": ok, "detail": detail, "how": how})

    # --- puesta en marcha
    if not executor or not executor.get("ok"):
        add("executor", "Puesta en marcha", "Activar la gestión (ejecutor)", False,
            "Sin el ejecutor no funcionan Archivos, Servicios, Firewall ni las acciones sobre contenedores.",
            "docker compose --profile manage up -d")
    else:
        outdated = executor.get("api", 1) < executor.get("expected", 1)
        add("executor", "Puesta en marcha", "Ejecutor activo y al día", not outdated,
            "Está activo pero con una versión anterior al panel." if outdated else "",
            "docker compose --profile manage up -d" if outdated else "")
    add("public_url", "Puesta en marcha", "Definir PUBLIC_URL en el .env", bool(public_url),
        "Se usa para el login con GitHub y para el enlace al panel en los correos.",
        "PUBLIC_URL=https://<tu-servidor>.<tu-tailnet>.ts.net:8443  y luego  docker compose up -d")
    add("github", "Puesta en marcha", "Entrar con GitHub", github_enabled and github_accounts > 0,
        "Falta crear la OAuth App." if not github_enabled else "Falta añadir tu cuenta en Usuarios." if not github_accounts else "",
        "GitHub → Settings → Developer settings → OAuth Apps; pon GITHUB_CLIENT_ID/SECRET en .env; añade tu usuario en Usuarios"
        if not github_enabled else "Gestión → Usuarios → Nuevo acceso → GitHub")
    add("resend", "Puesta en marcha", "Conectar Resend", resend,
        "", "Crea una clave Full access en resend.com/api-keys y ponla como RESEND_API_KEY en .env")
    add("mail_alerts", "Puesta en marcha", "Recibir las alertas por correo", bool(mail_cfg.get("enabled")),
        "", "Gestión → Correo → Alertas por correo → activar, remitente y destinatario → Enviar prueba")

    # --- seguridad (a partir del estado real)
    net = snap.get("network") or {}
    owners = {}
    for ctr in (snap.get("containers") or {}).get("items", []):
        for p in ctr.get("ports", []):
            if m := re.match(r"(?:([\d.]+):)?(\d+)→\d+/(\w+)", p):
                if not m[1] or m[1] == "0.0.0.0":
                    owners[(m[3], int(m[2]))] = ctr["name"]
    exposed = sorted({f"{port}/{proto} ({name})" for (proto, port), name in owners.items()})
    public_direct = bool(net.get("public_ip")) and any(
        ip.split("/")[0] == net.get("public_ip") for i in net.get("interfaces", []) for ip in i.get("ips", []))
    where = "internet" if public_direct else "toda tu red local"
    add("docker_ports", "Seguridad", "Puertos de Docker abiertos a todas las IPs", not exposed,
        f"{len(exposed)} puertos accesibles desde {where} (Docker se salta ufw): {', '.join(exposed[:12])}"
        + ("…" if len(exposed) > 12 else "") if exposed else "",
        "En el docker-compose.yml de cada proyecto publica el puerto como \"127.0.0.1:PUERTO:PUERTO\" "
        "o con la IP de Tailscale; luego docker compose up -d. La página Firewall te guía en cada uno.")
    listening = net.get("listening") or []
    ftp = [p for p in listening if p.get("port") == 21 and p.get("scope") != "local"]
    add("ftp", "Seguridad", "FTP sin cifrar abierto", not ftp,
        f"{ftp[0].get('process') or 'un servicio'} escucha en el puerto 21: las contraseñas viajan en claro." if ftp else "",
        "Si ya usas el gestor de archivos del panel: sudo systemctl disable --now vsftpd")
    ssh = [p for p in listening if p.get("port") == 22 and p.get("scope") == "todas"]
    add("ssh", "Seguridad", "SSH solo por Tailscale", None if ssh else True,
        f"SSH escucha en todas las interfaces{' con IP pública' if public_direct else ''}. "
        "Opcional pero recomendado: permitirlo solo por Tailscale." if ssh else "",
        "Firewall → Nueva regla: 22/tcp Solo Tailscale; luego borra la regla que abre 22 a todos "
        "(desde una terminal, comprobando antes que entras por Tailscale)")
    if fw is not None:
        add("ufw", "Seguridad", "ufw activo y denegando por defecto",
            bool(fw.get("active")) and (fw.get("defaults") or {}).get("incoming") == "deny",
            "", "sudo ufw default deny incoming && sudo ufw enable")
    failing = [a["msg"] for a in snap.get("alerts", []) if a.get("section") == "containers"]
    add("containers", "Seguridad", "Contenedores con problemas", not failing,
        "; ".join(failing[:6]), "Contenedores → ábrelo → pestaña Logs para ver por qué falla; reinícialo o elimínalo")

    # --- crecer
    weak = not agent_token or agent_token in ("cambia-esto", "changeme")
    add("agent_token", "Más nodos", "AGENT_TOKEN fuerte", None if remotes == 0 and not weak else not weak,
        "Necesario antes de añadir otro nodo." if weak else "",
        "AGENT_TOKEN=$(openssl rand -hex 32) en el .env del hub y de cada nodo")
    add("nodes", "Más nodos", "Añadir otro nodo al panel", None if remotes == 0 else True,
        f"{remotes} nodo(s) remoto(s) conectados." if remotes else "Cuando tengas otra máquina: agente + config/nodes.yml.",
        "README → Varios nodos")
    return c
