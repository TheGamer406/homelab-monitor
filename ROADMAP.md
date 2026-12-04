# Roadmap

De monitor de un servidor a gestor de homelab open source. Cada fase deja algo usable y
se cierra con un commit. Estado: ✅ hecho · 🚧 en curso · ⏳ pendiente

## Principios de diseño

- **Monitor y ejecutor separados.** El monitor (hub/agente) solo lee. Los cambios los hace
  un servicio aparte, el *ejecutor*, que no tiene red (solo un socket unix) y solo acepta
  una lista cerrada de operaciones validadas. Nada de "ejecuta este comando".
- **Opt-in.** El ejecutor es privilegiado, así que no arranca por defecto: se activa con
  `docker compose --profile manage up -d`. Sin él, la plataforma es solo de lectura.
- **Identidad de Tailscale.** Sin contraseñas propias: `tailscale serve` indica quién hace la
  petición. Admins por configuración; por defecto, el dueño del nodo.
- **Todo cambio queda registrado** (quién, qué, cuándo, en qué nodo, resultado).
- **Multi-nodo desde el inicio.** Cada acción se dirige a un nodo; el hub la reenvía al agente
  de ese nodo con su token.
- **Barandillas.** El firewall nunca toca SSH ni Tailscale; systemd no deja parar servicios
  críticos; el gestor de archivos solo ve las carpetas configuradas.

## Fase 0 — Repositorio ✅
- [x] git, licencia MIT, `.gitignore`, sin datos personales en el código
- [x] Roadmap por fases
- [x] Runtime de GPU configurable (`DOCKER_RUNTIME`) en vez de fijo

## Fase 1 — Base de gestión (seguridad) ✅
- [x] Servicio *ejecutor* (`MODE=executor`) en socket unix, sin red
- [x] Identidad por cabeceras de Tailscale, roles admin / lector, `/api/me`
- [x] Protección CSRF (cabecera propia obligatoria en peticiones que cambian algo)
- [x] Registro de auditoría persistente (`data/audit.jsonl`) y sección **Registro**
- [x] Proxy genérico hub → ejecutor local o agente remoto (con streaming)
- [x] UI: usuario y modo (lectura / gestión) visibles, diálogos de confirmación

## Fase 2 — Contenedores ✅
- [x] Iniciar / parar / reiniciar / pausar desde la ficha del contenedor
- [x] Logs (últimas N líneas, auto-refresco, filtro)

## Fase 3 — Archivos ✅
- [x] Explorador de carpetas permitidas (`FILE_ROOTS`)
- [x] Subir (arrastrar y soltar, con progreso), descargar, crear carpeta, renombrar, borrar
- [x] Protección contra salirse de las carpetas (rutas, symlinks); dueño heredado de la carpeta

## Fase 4 — Servicios (systemd) ✅
- [x] Lista de servicios con estado y filtro
- [x] Iniciar / parar / reiniciar / habilitar / deshabilitar, con lista de servicios protegidos
- [x] Logs de journald por servicio

## Fase 5 — Firewall ✅ (primera versión)
- [x] Estado de ufw y reglas
- [x] **Mapa de exposición**: por puerto, si está abierto a internet, a la LAN, solo Tailscale o local,
      cruzando puertos en escucha + reglas ufw + puertos publicados por Docker
- [x] Aviso de puertos de Docker que se saltan ufw y cómo cerrarlos
- [x] Abrir puerto (a todos / solo Tailscale / desde una red) y borrar reglas, con barandillas

## Fase 6 — Usuarios y permisos ✅
- [x] Login con usuario y contraseña del servidor (`/etc/shadow`, yescrypt), nunca `root`
- [x] Permisos por usuario, grupo de Linux o cuenta de Tailscale: secciones, gestión, nodos y carpetas
- [x] El servidor filtra los datos según permisos (no solo la interfaz)
- [x] Sesiones con cookie HttpOnly/SameSite, caducidad, guardadas como hash
- [x] Límite de intentos (por usuario y por IP) y logins en el registro
- [x] Configuración local fuera de git (`config/*.yml`; solo se versionan los ejemplos)

## Fase 7 — Login obligatorio ✅
- [x] Sin acceso anónimo ni automático por Tailscale: siempre pantalla de login
- [x] Continuar con GitHub (OAuth; id de cuenta fijado en el primer acceso)
- [x] Usuario y contraseña: cuentas propias del panel (scrypt) o usuarios de Linux autorizados, en el mismo formulario
- [x] Página **Usuarios**: crear, editar permisos, cambiar contraseña, desactivar, borrar, ver y cerrar sesiones
- [x] `cli.py` para crear el primer administrador; migración automática del antiguo `config/access.yml`
- [x] Siempre queda un admin; nadie puede quitarse su propio acceso de admin

## Fase 8 — Correo con Resend ✅
- [x] Envíos recientes con estado, filtro y vista previa segura (iframe sin scripts)
- [x] Dominios con registros DNS (copiar) y "volver a comprobar"; claves API (solo lectura)
- [x] Cancelar envíos programados; correo de prueba
- [x] Alertas del servidor por correo: niveles, resueltas, nodo caído, agrupadas, sin repetir (cooldown)
- [x] Clave solo en `.env`; permiso propio `mail`; todo en el Registro

## Fase 9 — Editor de archivos ✅
- [x] Editor en el navegador (CodeMirror 6) con modo Vim (`:w`, `:q`, `:wq`) o normal (`Ctrl+S`)
- [x] Resaltado por tipo de archivo; ajuste de línea; preferencias recordadas
- [x] Guardado atómico conservando permisos y dueño; conflicto detectado por hash del contenido
- [x] Crear archivos nuevos; rechaza binarios y no-UTF-8; máx. 2 MB
- [x] Bundle local (sin CDN) que solo se carga al abrir el editor

## Fase 10 — Vista Proyecto y contexto para Claude ✅
- [x] Vista **Proyecto** (clic en tu usuario): pendientes que se comprueban solos con el estado real,
      lista de tareas propia, ideas (`docs/IDEAS.md`) y mapa del código (graphify) aislado y sin CDN
- [x] `CLAUDE.md` con arquitectura, reglas, pruebas y despliegue; grafo de graphify para navegar el código
- [x] El hub toma la versión del ejecutor de su propio código (una sola fuente)

## Fase 11 — Minecraft y barra lateral por grupos ✅
- [x] Detección de servidores `itzg/minecraft-server` (o etiqueta `homelab.minecraft=true`) y su carpeta `/data`
- [x] RCON con `docker exec … rcon-cli` desde el ejecutor (sin red, sin contraseña) y solo en esos contenedores
- [x] Jugadores: vida, comida, nivel, posición, dimensión, inventario, equipo, Ender, Curios y estadísticas
      (lector NBT propio; en vivo por RCON si está conectado)
- [x] Acciones con lista cerrada (anunciar, guardar, hora, clima, dificultad, lista blanca, op, expulsar, banear,
      modo de juego, curar) y consola de comandos del juego, todo en el Registro
- [x] Mods: metadatos del `.jar`, activar/desactivar, actualizaciones por hash en Modrinth y versión de NeoForge
- [x] Avisos de seguridad (`online-mode=false` sin lista blanca, RCON publicado)
- [x] Permiso de gestión propio `minecraft`
- [x] Barra lateral en grupos plegables (Monitor, Gestión, Juegos), recordados; «Cerrar/Abrir todo»; Alt+clic deja solo uno

## Fase 12 — IA: sesiones de Claude Code ✅
- [x] Grupo **IA** en la barra lateral con la página **Claude Code** y permiso de gestión propio `ai`
- [x] Nueva sesión con Remote Control (`claude remote-control`) en una carpeta de `FILE_ROOTS`, con nombre
      y modo de permisos; enlace para abrirla en el celular o claude.ai/code
- [x] Sesiones abiertas (las del panel y cualquier `claude` en un tmux del usuario): pantalla en vivo,
      teclas de una lista cerrada para responder preguntas, cerrar
- [x] Historial de conversaciones (`~/.claude/projects`): buscar, filtrar por carpeta, reabrir con
      `--resume --remote-control` y borrar del todo (transcripción, copias, tareas, `history.jsonl`)
- [x] tmux como el usuario (nunca root) dentro de `systemd-run --scope`: sobrevive al ejecutor
- [x] Las páginas de gestión ya no se quedan en «Comprobando el ejecutor…» al abrirlas por enlace; API del ejecutor 4

## Fase 13 — Próximo ⏳
- [ ] IA: arrancar al encender el servidor las sesiones marcadas como fijas
- [ ] Minecraft: instalar la actualización de un mod desde Modrinth (descarga en el hub, hash verificado, copia del anterior)
- [ ] Minecraft: copias de seguridad del mundo (programadas y bajo demanda) y restaurar
- [ ] Minecraft: chat en vivo y aviso en el panel cuando entra/sale alguien
- [ ] Minecraft: gestionar la lista blanca y los operadores como lista (añadir/quitar varios)
- [ ] Terminal web opcional (como usuario no root, con nvim) para quien la quiera
- [ ] Segundo factor (TOTP) para cuentas del panel y usuarios de Linux
- [ ] Firewall: reglas en la cadena `DOCKER-USER` (persistentes) para cerrar puertos de Docker sin tocar el compose
- [ ] Contenedores: actualizar imagen / recrear stack de compose
- [ ] Historial persistente (SQLite) para que no se pierda al reiniciar
- [ ] Más canales de notificación (ntfy / Telegram)
- [ ] Recibir eventos de Resend por webhook (rebotes en tiempo real)
- [x] CI en GitHub Actions (tests + sintaxis)
- [ ] Tests de integración (API completa con ejecutor de prueba)
- [ ] Interfaz en inglés (i18n) para la versión pública
- [ ] Guía de instalación en un comando y capturas para el README
