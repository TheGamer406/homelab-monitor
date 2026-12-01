# Homelab Monitor

Dashboard ligero (~50 MB de RAM) para monitorear el servidor: CPU por núcleo, RAM/swap,
temperaturas (CPU, NVMe, placa, GPU), GPU NVIDIA, discos e I/O, red e IPs (LAN, Tailscale, pública),
peers de Tailscale, puertos en escucha con su proceso/contenedor, contenedores Docker (estado,
health, CPU, RAM, puertos) y procesos. Historial de 1 h (cada 3 s) y 24 h (cada minuto), y alertas
automáticas (RAM, swap, temperatura, disco, contenedores caídos o unhealthy).

## Acceso

Solo por Tailscale y con HTTPS: `https://<tu-servidor>.<tu-tailnet>.ts.net:8443`

El contenedor escucha solo en `127.0.0.1:7070`, así que no se puede abrir desde la LAN ni desde
internet. `tailscale serve` lo publica en el tailnet con un certificado `*.ts.net` válido (sin Funnel,
así que tampoco sale a internet).

```bash
docker compose up -d --build              # levantar o actualizar
sudo ./scripts/tailscale-serve.sh 8443    # una sola vez; queda guardado en tailscaled
```

## Varios nodos

La misma imagen sirve como **hub** (UI + API) o como **agente** (solo API, protegida con token).

1. En el nodo nuevo: copia esta carpeta y crea `.env` con el mismo `AGENT_TOKEN` que el `.env` del hub.
2. `TS_IP=$(tailscale ip -4) docker compose -f docker-compose.agent.yml up -d --build`
   (el agente escucha solo en la IP de Tailscale del nodo).
3. En el hub, añádelo en `config/nodes.yml` y ejecuta `docker restart homelab-monitor`:
   ```yaml
   nodes:
     - name: raspberry
       url: http://100.x.y.z:7070
   ```
Con más de un nodo aparece una **Vista general** con una tarjeta por nodo y su estado.
En nodos sin GPU NVIDIA, deja comentado `runtime: nvidia`.

## Notas

- Para ver todo el host, el contenedor usa `network_mode/pid/cgroup: host`, monta `/` en
  solo lectura y tiene acceso al socket de Docker. En la práctica eso equivale a tener acceso
  root al host, así que mantenlo detrás de Tailscale.
- `PUBLIC_IP_LOOKUP=false` en `.env` desactiva la consulta de la IP pública a api.ipify.org (cada 30 min).
- El historial se guarda en memoria, así que se pierde al reiniciar el contenedor.
- API: `/api/nodes`, `/api/nodes/{id}/snapshot`, `/api/nodes/{id}/history?range=1h|24h`.
