# Homelab Monitor — guía para Claude

Panel web para monitorear y gestionar servidores de un homelab. Interfaz en **español**.
Hoja de ruta: `ROADMAP.md` · ideas sin evaluar: `docs/IDEAS.md` · uso: `README.md`.

## Arquitectura (léela antes de tocar nada)

Tres modos de la **misma imagen** (`MODE`):

| Modo | Qué es | Red | Privilegios |
|---|---|---|---|
| `hub` (`homelab-monitor`) | API + UI, métricas, login, permisos, registro | `127.0.0.1:7070`, publicado con `tailscale serve` | lee el host (`/hostfs` ro, pid/net/cgroup host) |
| `agent` | solo API con `AGENT_TOKEN` para otros nodos | IP de Tailscale del nodo | igual que el hub |
| `executor` (`homelab-executor`) | **hace los cambios** (Docker, archivos, systemd, ufw) | **ninguna**: socket unix `/run/homelab/executor.sock` | `privileged`, `pid: host`, `nsenter -t 1` |

Flujo de una acción: navegador → hub (`security.need(cap)`: sesión + permiso + CSRF) →
`proxy.py` → ejecutor local o agente remoto → ejecutor. El hub audita en `data/audit.jsonl`.

```
app/main.py         rutas del hub/agente
app/collector.py    métricas (psutil, /proc, cgroups, nvidia-smi, Docker/Tailscale por socket)
app/access.py       cuentas (data/access.json), login local/Linux/GitHub, sesiones, permisos, filtrado
app/security.py     identidad por sesión, need(cap), CSRF (cabecera X-Homelab: 1), auditoría
app/proxy.py        reenvío streaming hub -> ejecutor/agente
app/mail.py         Resend: envíos, dominios, alertas por correo
app/minecraft.py    actualizaciones de mods (Modrinth) y NeoForge, consultadas desde el hub
app/cli.py          gestión de accesos por terminal
app/executor/       *_ops.py: una operación validada por endpoint (/x/<módulo>/...); nbt.py lector NBT
app/static/         UI sin build: app.js (monitor), manage.js (gestión), minecraft.js, ai.js, style.css
editor/             fuente del editor (CodeMirror 6 + Vim) -> app/static/vendor/editor.js
tests/              unittest de las protecciones (se corren dentro de la imagen)
```

## Reglas del proyecto

- **Nada de "ejecutar comando arbitrario".** Cada operación nueva del ejecutor es un endpoint
  concreto con validación estricta (nombres con regex, rutas con `files_ops.resolve`, listas de
  operaciones permitidas) y se llama sin shell (`host.run([...])`).
- **Barandillas que no se quitan:** no cerrar SSH/Tailscale en el firewall, no tocar
  dbus/systemd-*/tailscaled/docker, no parar el propio panel, no salir de `FILE_ROOTS`,
  siempre al menos un admin, nadie se quita su propio admin, `root` nunca entra.
- **Login obligatorio.** Todo endpoint de datos usa `Depends(security.need(...))`. Los datos que
  un usuario no puede ver se filtran en el servidor (`access.filter_snapshot`), no solo en la UI.
- **Permisos:** `view` (secciones) y `manage` (`containers files services firewall audit users mail minecraft ai`).
  Una capacidad nueva va en `access.MANAGE`, en `EXEC_CAPS` de `main.py` si pasa por el ejecutor,
  y en `MANAGE`/`MANAGE_ES` del frontend.
- **Si cambias la API del ejecutor**, sube `API_VERSION` en `app/executor/app.py` y
  `EXECUTOR_API` en `app/static/app.js`: así el panel avisa de que hay que recrearlo.
- **Sin datos personales en el repo** (es público): nada de dominios de tailnet, IPs, logins,
  emails ni tokens. La configuración local va en `.env`, `config/*.yml` (solo se versionan
  `*.example.yml`) y `data/`, todos ignorados por git.
- **Frontend:** JS vanilla sin build; reutiliza `esc()` para todo lo que venga de datos,
  `dialog()` para confirmar acciones destructivas, `act()` para mostrar el resultado.
  Los atajos globales se ignoran si se escribe en un input o en el editor.
- **Commits** por fase/cambio, en español, con el email noreply de GitHub configurado en el repo.

## Probar

```bash
docker build -t homelab-monitor:test .
docker run --rm -v "$PWD/tests:/tests:ro" homelab-monitor:test python -W ignore -m unittest discover -s /tests
for f in app/static/*.js; do node --check "$f"; done
```

Para probar la UI o el ejecutor **no uses los contenedores de producción**: levanta un hub en
`127.0.0.1:7071` y un ejecutor **sin privilegios** con una carpeta de prueba como `FILE_ROOTS`
(compartiendo un volumen para el socket), y conéctate con Playwright. Lo que necesita root en el
host (systemd, ufw) se prueba con datos simulados o tests unitarios de los parsers.

## Desplegar

```bash
docker compose up -d --build                    # monitor (hub)
docker compose --profile manage up -d           # recrea el ejecutor con la imagen nueva
```

El ejecutor es privilegiado: **recrearlo lo hace el usuario**, no Claude. Tras cambiar código
del ejecutor, avisa de que hay que ejecutar el segundo comando.

## Editor

Tras tocar `editor/src/editor.js`: `cd editor && npm ci && npm run build` y commitea el bundle.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- When graphify-out/graph.json exists, run `graphify query "<question>"` before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. Read raw files only for lines the graph or an earlier read already located. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. When the answer is under a Markdown heading, `graphify section "<heading>"` prints that section's text, so the .md need not be opened. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.
