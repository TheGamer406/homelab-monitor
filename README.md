# Homelab Monitor

Panel ligero para **monitorear y gestionar** los servidores de tu homelab desde el navegador.
Pensado para acceder por [Tailscale](https://tailscale.com) (sin puertos abiertos a internet), con
login obligatorio por GitHub, cuenta propia o usuario del servidor.

- **Monitor** (~50 MB de RAM): CPU por núcleo, RAM/swap, temperaturas, GPU NVIDIA, discos e I/O,
  red e IPs, peers de Tailscale, puertos en escucha con su proceso o contenedor, contenedores
  Docker y procesos. Historial de 1 h y 24 h, y alertas.
- **Gestión** (opcional): iniciar/parar/reiniciar contenedores y ver sus logs, **gestor de
  archivos** con subida por arrastre, **servicios systemd** y **firewall** (ufw) con un mapa de
  qué está expuesto a internet.
- **Editor de archivos** en el navegador (CodeMirror con **modo Vim**: `:w`, `:q`, `:wq`…) para tu
  `.env`, configs de compose, nginx, YAML… sin abrir una terminal.
- **Correo con Resend**: tus envíos y dominios, y las alertas del servidor por correo.
- **Minecraft**: jugadores conectados con vida, comida, nivel e inventario; mods con aviso de
  actualizaciones (Modrinth); consola, log en vivo y acciones (anunciar, guardar, op, banear…).
- **IA → Claude Code**: abre sesiones de Claude Code con Remote Control en una carpeta del servidor
  para seguirlas desde el celular (app de Claude) o claude.ai/code; reabre conversaciones del
  historial o bórralas del todo.
- **Barra lateral por grupos** (Monitor, Gestión, Juegos, IA) que se pliegan y se recuerdan.
- **Varios nodos**: un hub con la interfaz y un agente ligero en cada máquina.
- **Vista Proyecto** (clic en tu usuario): lo que te falta configurar o asegurar, comprobado en vivo;
  tu lista de tareas; ideas para evaluar; y el mapa del código generado con [graphify](https://github.com/Graphify-Labs/graphify).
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
| **Usuarios** | — | Login obligatorio (GitHub, cuenta del panel o usuario de Linux) y permisos por persona (ver abajo) |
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

**El login es obligatorio para todos.** Estar en el tailnet solo te deja llegar a la pantalla de login.
Se puede entrar de dos formas:

- **Continuar con GitHub** (si lo configuras, ver abajo).
- **Usuario y contraseña**: una cuenta propia del panel **o** un usuario de Linux del servidor
  autorizado (con su contraseña de Linux). Es el mismo formulario; `root` nunca puede entrar.

Los accesos se gestionan en la página **Usuarios** (o con `cli.py`). Tipos: cuenta del panel,
usuario de Linux, grupo de Linux y cuenta de GitHub. Cada acceso tiene un rol (`admin`,
`operator`, `viewer`) o permisos a medida: qué secciones ve, qué gestiona (`containers`, `files`,
`services`, `firewall`, `audit`, `users`, `mail`), a qué nodos accede y qué carpetas ve en Archivos.

**Primer administrador** (instalación nueva):

```bash
docker exec -it homelab-monitor python cli.py allow-linux tu-usuario --role admin   # con tu contraseña de Linux
# o una cuenta propia del panel:
docker exec -it homelab-monitor python cli.py add-local admin --role admin
```

**Login con GitHub:** crea una OAuth App en GitHub → Settings → Developer settings → OAuth Apps con
callback `<tu URL>/api/auth/github/callback` (la página Usuarios te muestra la URL exacta), pon
`GITHUB_CLIENT_ID` y `GITHUB_CLIENT_SECRET` en el `.env`, reinicia, y añade tu usuario de GitHub en
**Usuarios**. El id numérico de la cuenta se fija en el primer acceso, así que renombrar otra cuenta
de GitHub a tu nombre no da acceso.

Seguridad del login: el servidor aplica los permisos (lo que no puedes ver no llega a tu navegador);
contraseñas del panel con scrypt y de Linux contra `/etc/shadow`; 5 intentos por usuario y 20 por IP
cada 10 minutos; sesiones de 24 h sin uso (7 días como máximo), guardadas como hash y revocables desde
**Usuarios**; siempre debe quedar un administrador, y nadie puede quitarse a sí mismo el acceso de admin.
Todo queda en el **Registro**.

## Editor de archivos

En **Archivos**, haz clic en cualquier archivo de texto (hasta 2 MB) para abrirlo en el editor:

- Modo **Vim** activable (`i`, `Esc`, `:w`, `:q`, `:wq`, `dd`, `yy`, `/buscar`, macros…) o edición normal con `Ctrl+S`.
- Resaltado para `.env`, YAML, JSON, Python, JS/TS, Dockerfile, nginx, shell, TOML, SQL, Markdown…
- Guardado atómico que **conserva permisos y dueño** del archivo.
- Si el archivo cambió en el disco mientras lo editabas, te avisa en lugar de pisar esos cambios.
- Avisa antes de cerrar con cambios sin guardar. No abre binarios ni archivos que no sean UTF-8.
- Cada guardado queda en el **Registro** (la ruta y el tamaño, nunca el contenido).

¿Por qué no un `nvim` real? Necesitaría una terminal web y, como el ejecutor corre como root, sería una
terminal root en el navegador sin forma de limitar qué archivos toca. El editor web da lo mismo para
editar configuración sin ese riesgo.

El editor se empaqueta desde `editor/` (CodeMirror 6 + [@replit/codemirror-vim](https://github.com/replit/codemirror-vim))
en `app/static/vendor/editor.js`; para regenerarlo: `cd editor && npm ci && npm run build`.

## Correo con Resend

Si usas [Resend](https://resend.com), la página **Gestión → Correo** muestra tus envíos recientes con
su estado (entregado, abierto, rebotado, spam…), la vista previa de cada correo, tus dominios con sus
registros DNS y tus claves API. Desde ahí puedes volver a comprobar el DNS de un dominio, cancelar
envíos programados y mandar un correo de prueba.

Además el monitor puede **enviarte las alertas del servidor por correo** (críticas y/o avisos, también
cuando se resuelven o un nodo deja de responder), agrupadas en un solo correo y sin repetir la misma
alerta antes del tiempo que elijas.

1. Crea una clave en [resend.com/api-keys](https://resend.com/api-keys): **Full access** para ver
   todo, o **Sending access** si solo quieres las alertas.
2. Ponla en el `.env` como `RESEND_API_KEY=re_…` y ejecuta `docker compose up -d`.
3. En **Correo → Alertas por correo** elige remitente (de un dominio verificado) y destinatarios.

La clave solo vive en el `.env`: el panel nunca la muestra ni la guarda en otro sitio.

## Minecraft

La página **Juegos → Minecraft** detecta los contenedores de
[`itzg/minecraft-server`](https://github.com/itzg/docker-minecraft-server) (o cualquiera con la
etiqueta `homelab.minecraft=true`) que tengan su carpeta de datos montada en `/data`. Necesita el
ejecutor y el permiso de gestión **Minecraft**.

- **Resumen**: estado, jugadores conectados, TPS por dimensión, versión y loader, y avisos de
  seguridad (por ejemplo `online-mode=false` sin lista blanca con el puerto abierto a internet).
  Acciones rápidas: anunciar, guardar el mundo, hora, clima, dificultad, lista blanca, reiniciar/parar.
- **Jugadores**: todos los que han entrado, con vida, comida, nivel, dimensión y tiempo jugado.
  La ficha de cada uno muestra equipo, inventario, cofre de Ender, Curios y estadísticas, y permite
  curar, expulsar, banear, hacer op, cambiar el modo de juego… Si está conectado, los datos van en vivo.
- **Mods**: los `.jar` con nombre y versión leídos del propio archivo; activar/desactivar (se renombra a
  `.jar.disabled`); y **buscar actualizaciones** en Modrinth por el hash de cada archivo (también avisa
  si hay una NeoForge más nueva). A Modrinth solo le llegan hashes, nunca datos del servidor.
- **Consola**: el log del servidor en vivo y una línea para comandos del juego (por RCON).
- **Ajustes**: `server.properties` (la contraseña de RCON nunca sale del ejecutor) y acceso directo al
  editor para ese archivo y el compose.

El ejecutor habla con el juego con `docker exec <contenedor> rcon-cli` (no necesita red ni conocer la
contraseña) y solo con los contenedores detectados. Todo lo que cambia algo queda en el Registro.

## IA: sesiones de Claude Code

La página **IA → Claude Code** gestiona [Claude Code](https://code.claude.com) con
**Remote Control** en el servidor, para seguir trabajando desde el celular (app de Claude → Code) o
desde claude.ai/code. Necesita el ejecutor, el permiso de gestión **IA** y Claude Code instalado e
iniciado una vez por el usuario de Linux que lo usa (`~/.local/bin/claude`).

- **Nueva sesión**: `claude remote-control` en una carpeta de `FILE_ROOTS`, con nombre y modo de
  permisos. Muestra el enlace para abrirla y la **pantalla** de la sesión, con unas pocas teclas
  (Enter, y/n, flechas, Esc) para responder preguntas como «¿confías en esta carpeta?».
- **Abiertas ahora**: las que abrió el panel y cualquier `claude` que corra en un tmux de ese usuario;
  se pueden cerrar.
- **Historial**: las conversaciones guardadas en `~/.claude/projects`, con título, carpeta y última
  actividad. **Reabrir** lanza `claude --resume <id> --remote-control`; **Borrar** elimina la
  transcripción, las copias de archivos, sus tareas y sus líneas de `history.jsonl` (no la copia que
  pueda quedar en claude.ai).

Las sesiones corren en **tmux como ese usuario** (nunca como root), lanzadas con `systemd-run --scope`
para que sigan vivas aunque se recree el ejecutor; se cierran si se apaga el servidor. El usuario se
detecta solo (el único con `~/.claude`); si hay varios, indícalo con `CLAUDE_USER`.

## Configuración (`.env`)

| Variable | Por defecto | Para qué |
|---|---|---|
| `AGENT_TOKEN` | — | Secreto compartido entre hub y agentes |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | — | Activan "Continuar con GitHub" |
| `PUBLIC_URL` | se deduce | URL con la que abres el panel (callback de GitHub y enlace en los correos) |
| `RESEND_API_KEY` | — | Activa la página Correo y las alertas por correo |
| `FILE_ROOTS` | `/home,/srv,/mnt,/media` | Carpetas visibles en el gestor de archivos |
| `CLAUDE_USER` | el único con `~/.claude` | Usuario de Linux de la sección IA (Claude Code) |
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
  access.py       cuentas, login (panel / Linux / GitHub), sesiones, permisos, filtrado de datos
  security.py     identidad por sesión, CSRF, registro de auditoría
  cli.py          gestión de accesos desde la terminal
  mail.py         Resend: envíos, dominios y alertas por correo
  proxy.py        reenvío al ejecutor local o al agente remoto (streaming)
  executor/       docker_ops, files_ops, systemd_ops, firewall_ops
  static/         interfaz (HTML/CSS/JS sin dependencias ni build)
  project.py      vista Proyecto: pendientes automáticos, tareas, ideas y mapa del código
docs/IDEAS.md     ideas para evaluar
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
