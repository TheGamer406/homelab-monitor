# Homelab Monitor

Panel ligero para **monitorear y gestionar** los servidores de tu homelab desde el navegador.
Pensado para acceder por [Tailscale](https://tailscale.com): sin contraseñas nuevas, sin puertos
abiertos a internet.

- **Monitor** (~50 MB de RAM): CPU por núcleo, RAM/swap, temperaturas, GPU NVIDIA, discos e I/O,
  red e IPs, peers de Tailscale, puertos en escucha con su proceso o contenedor, contenedores
  Docker y procesos. Historial de 1 h y 24 h, y alertas.
- **Gestión** (opcional): iniciar/parar/reiniciar contenedores y ver sus logs, **gestor de
  archivos** con subida por arrastre, **servicios systemd** y **firewall** (ufw) con un mapa de
  qué está expuesto a internet.
- **Varios nodos**: un hub con la interfaz y un agente ligero en cada máquina.
- Buscador global (`Ctrl K`): encuentra cualquier contenedor, puerto, IP o proceso.

## Instalación rápida

```bash
git clone <este-repo> homelab-monitor && cd homelab-monitor
cp .env.example .env              # y cambia AGENT_TOKEN
docker compose up -d --build      # solo monitor (lectura)
sudo ./scripts/tailscale-serve.sh 8443   # publícalo por HTTPS dentro de tu tailnet
```

Abre `https://<tu-servidor>.<tu-tailnet>.ts.net:8443`.

Para activar la **gestión**:

```bash
docker compose --profile manage up -d --build
```

## Modelo de seguridad

Lee esto antes de activar la gestión: el ejecutor equivale a tener **root** en el servidor.

| Pieza | Qué puede hacer | Cómo se protege |
|---|---|---|
| **Monitor** (`homelab-monitor`) | Leer métricas del host | Escucha solo en `127.0.0.1`; se publica únicamente dentro del tailnet con `tailscale serve` |
| **Ejecutor** (`homelab-executor`) | Cambios en el host | Opt-in (`--profile manage`), **sin red** (solo un socket unix con el monitor), solo operaciones concretas y validadas (no hay "ejecutar comando") |
| **Usuarios** | — | Identidad de Tailscale o login con usuario del servidor; permisos por usuario/grupo en `config/access.yml` (ver abajo) |
| **Peticiones** | — | Cabecera anti-CSRF obligatoria en todo lo que cambia algo |
| **Registro** | — | Cada acción queda en `data/audit.jsonl` (quién, qué, nodo, resultado) y en la página **Registro** |

Barandillas incluidas:
- **Firewall:** nunca deniega ni borra reglas que mantienen SSH o Tailscale.
- **Servicios:** `dbus`, `systemd-*`, `tailscaled`, `docker`… no se tocan; `ssh` y la red se pueden reiniciar, no parar.
- **Contenedores:** el propio panel no se puede parar (sí reiniciar).
- **Archivos:** solo las carpetas de `FILE_ROOTS`; los symlinks se resuelven como rutas del host para que no se pueda salir.

> **Docker y ufw:** los puertos que publica Docker **se saltan ufw**. La página Firewall los marca
> y explica cómo cerrarlos (publicarlos en `127.0.0.1` o en la IP de Tailscale).

## Quién puede entrar y qué puede hacer

Hay dos formas de entrar:

1. **Tailscale** — los `ADMINS` del `.env` (por defecto, el dueño del nodo) entran directos como admin.
   Otras cuentas de Tailscale pueden tener permisos en `config/access.yml`.
2. **Usuario del servidor** — usuario y contraseña de Linux del hub (pantalla de login). Solo entran
   los usuarios o grupos que aparezcan en `config/access.yml`; `root` nunca.

```bash
cp config/access.example.yml config/access.yml   # se recarga sola al guardar
```

```yaml
users:
  tu-usuario: admin
  ana: viewer                       # ve todo, no gestiona nada
  pedro: operator                   # ve todo, gestiona contenedores y servicios
  fotos:                            # a medida
    view: [overview]
    manage: [files]
    files: [/srv/fotos]             # en Archivos solo ve esta carpeta
groups:
  homelab: viewer                   # cualquiera del grupo Linux "homelab"
anonymous: none                     # sin sesión: pantalla de login
```

Permisos: `view` (secciones del monitor), `manage` (`containers`, `files`, `services`, `firewall`,
`audit`), `nodes` (a qué nodos accede) y `files` (carpetas). El servidor aplica los permisos: lo que no
puedes ver no llega a tu navegador. Las contraseñas se comprueban contra `/etc/shadow` (yescrypt/SHA-512),
con 5 intentos por usuario y 20 por IP cada 10 minutos. Las sesiones duran 24 h sin uso (7 días como
máximo) y en disco solo se guarda su hash.

## Configuración (`.env`)

| Variable | Por defecto | Para qué |
|---|---|---|
| `AGENT_TOKEN` | — | Secreto compartido entre hub y agentes |
| `ADMINS` | dueño del nodo | Logins de Tailscale con permiso de gestión, separados por coma |
| `AUTH` | `tailscale` | `none` = todos admin (solo en redes de total confianza) |
| `FILE_ROOTS` | `/home,/srv,/mnt,/media` | Carpetas visibles en el gestor de archivos |
| `DOCKER_RUNTIME` | `runc` | `nvidia` si hay GPU NVIDIA |
| `MONITOR_PORT` | `7070` | Puerto local del monitor |
| `PUBLIC_IP_LOOKUP` | `true` | Consulta la IP pública (api.ipify.org, cada 30 min) |

## Varios nodos

La misma imagen funciona como **hub** (UI + API), **agente** (solo API, con token) o **ejecutor**.

1. En el nodo nuevo, copia esta carpeta y crea un `.env` con el mismo `AGENT_TOKEN` que el hub.
2. `TS_IP=$(tailscale ip -4) docker compose -f docker-compose.agent.yml up -d --build`
   (añade `--profile manage` para poder gestionarlo).
3. En el hub, añádelo a `config/nodes.yml` (copia de `config/nodes.example.yml`) y reinicia:
   `docker restart homelab-monitor`.

```yaml
nodes:
  - name: raspberry
    url: http://100.x.y.z:7070
```

Las acciones sobre un nodo remoto van hub → agente (con token) → ejecutor del nodo, y se
registran en el hub.

## Arquitectura

```
navegador ──HTTPS (tailnet)──▶ tailscale serve ──▶ monitor/hub :7070 (127.0.0.1)
                                                    │  identidad, permisos, registro
                                                    ├──socket unix──▶ ejecutor (sin red, privilegiado)
                                                    │                    ├─ Docker API
                                                    │                    ├─ archivos (/host)
                                                    │                    └─ nsenter → systemctl / ufw del host
                                                    └──HTTP + token──▶ agente de otro nodo ──▶ su ejecutor
```

```
app/
  main.py         API del hub/agente, permisos y reenvío de acciones
  collector.py    métricas del host
  access.py       login con usuarios del servidor, sesiones, permisos, filtrado de datos
  security.py     identidad (sesión / Tailscale), CSRF, registro de auditoría
  proxy.py        reenvío al ejecutor local o al agente remoto (streaming)
  executor/       docker_ops, files_ops, systemd_ops, firewall_ops
  static/         interfaz (HTML/CSS/JS sin dependencias ni build)
tests/            tests de las protecciones del ejecutor
```

## Desarrollo

```bash
docker build -t homelab-monitor:latest .
docker run --rm -v "$PWD/tests:/tests:ro" homelab-monitor:latest python -m unittest discover -s /tests -v
```

Hoja de ruta: [ROADMAP.md](ROADMAP.md).

## Notas

- El historial se guarda en memoria: se pierde al reiniciar el contenedor.
- API de lectura: `/api/nodes`, `/api/nodes/{id}/snapshot`, `/api/nodes/{id}/history?range=1h|24h`.

## Licencia

[MIT](LICENSE)
