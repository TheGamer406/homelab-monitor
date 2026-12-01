# Ideas para evaluar

Ideas que aún no están en el roadmap. Cada una con una estimación rápida para decidir:
**valor** (cuánto aporta), **esfuerzo** (S = horas, M = un día, L = varios días) y **riesgo**
(qué podría salir mal). Cuando una se apruebe, pasa a `ROADMAP.md` como fase.

## Seguridad y acceso

### Segundo factor (TOTP) en el login
Código de 6 dígitos de una app (Aegis, Google Authenticator) además de la contraseña, para cuentas
del panel y usuarios de Linux. GitHub ya trae su propio 2FA.
- Valor: **alto** · Esfuerzo: **M** · Riesgo: bajo (con códigos de recuperación para no quedarse fuera)

### Cerrar puertos de Docker sin tocar cada compose (cadena `DOCKER-USER`)
Desde la página Firewall, un botón "Solo Tailscale" también para puertos de Docker, con reglas en
`DOCKER-USER` que sobrevivan a reinicios.
- Valor: **alto** (es el agujero más común en homelabs) · Esfuerzo: **M** · Riesgo: medio (reglas mal puestas pueden cortar servicios)

### Avisos de inicio de sesión
Correo (vía Resend) cuando alguien entra desde una IP nueva o hay muchos intentos fallidos.
- Valor: medio · Esfuerzo: **S** · Riesgo: bajo

### Escaneo de exposición desde fuera
Comprobar desde internet (un servicio externo o un nodo remoto) qué puertos responden de verdad,
para confirmar lo que el mapa de exposición deduce.
- Valor: medio · Esfuerzo: M · Riesgo: bajo

## Docker

### Actualizar imagen y recrear un stack de compose
Botón "Actualizar" por proyecto: `docker compose pull && up -d`, con log en vivo y el resultado
en el Registro. Opcionalmente avisar cuando hay imágenes nuevas (sustituye a Watchtower).
- Valor: **alto** · Esfuerzo: M · Riesgo: medio (una imagen nueva puede romper un servicio: guardar la anterior para volver)

### Editar el `docker-compose.yml` de cada proyecto y aplicarlo
Ya existe el editor de archivos: faltaría detectar los proyectos de compose y un botón "Aplicar cambios".
- Valor: alto · Esfuerzo: **S** · Riesgo: medio

### Uso de disco por contenedor, volumen e imagen
Saber qué ocupa espacio y limpiar imágenes o volúmenes sin usar con confirmación.
- Valor: medio · Esfuerzo: S · Riesgo: bajo (borrar volúmenes es irreversible: confirmar con el nombre)

## Monitor

### Historial persistente (SQLite) y rangos largos
Guardar métricas por minuto/hora para ver 7 y 30 días, y que no se pierdan al reiniciar.
- Valor: **alto** · Esfuerzo: M · Riesgo: bajo (vigilar tamaño en disco)

### Salud de discos (SMART)
Temperatura, horas de uso, sectores reasignados y alerta si un disco empieza a fallar.
- Valor: alto · Esfuerzo: S · Riesgo: bajo

### Comprobaciones de servicios (uptime)
Lista de URLs o puertos que el monitor comprueba cada minuto (HTTP 200, certificado TLS por caducar)
con alerta por correo.
- Valor: **alto** · Esfuerzo: S · Riesgo: bajo

### Umbrales de alertas configurables
Elegir desde el panel a partir de qué % de disco, RAM o temperatura salta cada alerta, por nodo.
- Valor: medio · Esfuerzo: S · Riesgo: bajo

## Operación

### Copias de seguridad
Programar copias (restic/borg) de carpetas y volúmenes a un disco u otro nodo, ver el estado de la
última copia y restaurar archivos sueltos.
- Valor: **muy alto** · Esfuerzo: L · Riesgo: medio (probar la restauración, no solo la copia)

### Tareas programadas (cron) visibles y editables
Ver los cron del sistema y de los usuarios, su última ejecución y salida.
- Valor: medio · Esfuerzo: M · Riesgo: medio

### Wake-on-LAN y apagado/reinicio de nodos
Encender un nodo apagado desde el panel y reiniciar con confirmación doble.
- Valor: medio · Esfuerzo: S · Riesgo: medio (reiniciar el hub corta el propio panel)

### Terminal web opcional (no root)
Para quien la quiera: terminal en el navegador como un usuario normal (con nvim), desactivada por
defecto y solo para admins.
- Valor: medio · Esfuerzo: M · Riesgo: **alto** si se configura mal (es una shell)

## Correo y notificaciones

### Webhooks de Resend
Recibir rebotes y quejas al momento (en vez de consultar la API) y alertar si suben.
- Valor: medio · Esfuerzo: S · Riesgo: bajo (necesita una URL pública para el webhook: valorar cómo exponerla)

### Más canales: ntfy, Telegram, Discord
Notificaciones push al móvil además del correo.
- Valor: alto · Esfuerzo: S · Riesgo: bajo

### Resumen diario o semanal por correo
Estado de todos los nodos, alertas de la semana, espacio libre y actualizaciones pendientes.
- Valor: medio · Esfuerzo: S · Riesgo: bajo

## Proyecto open source

### Interfaz en inglés (i18n)
Para que lo use más gente fuera del mundo hispanohablante.
- Valor: alto (para el proyecto público) · Esfuerzo: M · Riesgo: bajo

### Instalación en un comando y capturas en el README
Script `install.sh` que prepara `.env`, crea el primer admin y publica con `tailscale serve`.
- Valor: alto · Esfuerzo: S · Riesgo: bajo

### Imagen publicada en GHCR con versiones
Que instalar sea `docker compose pull` en vez de compilar, con etiquetas por versión y changelog.
- Valor: alto · Esfuerzo: S · Riesgo: bajo

### PWA para el móvil
Instalar el panel como app en el móvil, con notificaciones push.
- Valor: medio · Esfuerzo: M · Riesgo: bajo
