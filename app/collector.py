"""Recolector de métricas del host.

Corre dentro de un contenedor con pid/network/cgroup del host, así que ve
los procesos, interfaces y cgroups reales de la máquina.
"""
from __future__ import annotations

import json
import logging
import os
import platform
import shutil
import socket
import subprocess
import threading
import time
from collections import deque

import httpx
import psutil

log = logging.getLogger("collector")

HOSTFS = os.environ.get("HOSTFS", "/hostfs").rstrip("/")
DOCKER_SOCK = os.environ.get("DOCKER_SOCK", "/var/run/docker.sock")
TAILSCALE_SOCK = os.environ.get("TAILSCALE_SOCK", "/var/run/tailscale/tailscaled.sock")
INTERVAL = float(os.environ.get("INTERVAL", "3"))
PUBLIC_IP_LOOKUP = os.environ.get("PUBLIC_IP_LOOKUP", "true").lower() in ("1", "true", "yes")

REAL_FS = {"ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "vfat", "exfat", "ntfs", "ntfs3",
           "f2fs", "fuseblk", "nfs", "nfs4", "cifs", "smb3", "fuse.mergerfs", "fuse.sshfs"}
HIDDEN_NIC_PREFIXES = ("veth", "lo")

HISTORY_FIELDS = ("cpu", "mem", "swap", "cpu_temp", "gpu", "gpu_temp", "net_rx", "net_tx",
                  "disk_r", "disk_w")


def _read(path: str, default: str = "") -> str:
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return default


def _host_path(p: str) -> str:
    return f"{HOSTFS}{p}" if os.path.isdir(HOSTFS) else p


class Collector:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.snapshot: dict = {}
        self.hist_1h: deque = deque(maxlen=int(3600 / INTERVAL))
        self.hist_24h: deque = deque(maxlen=1440)  # 1 punto por minuto
        self._minute_buf: list[dict] = []
        self._minute_start = time.time()

        self._prev_net = None
        self._prev_disk = None
        self._prev_t = None
        self._prev_cg: dict[str, tuple[float, int]] = {}
        self._uid_map: dict[int, str] = {}
        self._uid_map_t = 0.0

        # caches de cosas lentas
        self._slow: dict[str, tuple[float, object]] = {}

        self.static = self._static_info()
        psutil.cpu_percent(percpu=True)
        self._stop = threading.Event()

    # ------------------------------------------------------------------ util
    def _cached(self, key: str, ttl: float, fn):
        now = time.time()
        hit = self._slow.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
        try:
            val = fn()
        except Exception as e:  # noqa: BLE001
            log.debug("fallo %s: %s", key, e)
            val = hit[1] if hit else None
        self._slow[key] = (now, val)
        return val

    # ---------------------------------------------------------- static info
    def _static_info(self) -> dict:
        osr = {}
        for line in _read(_host_path("/etc/os-release")).splitlines():
            if "=" in line:
                k, v = line.split("=", 1)
                osr[k] = v.strip('"')
        cpu_model = ""
        for line in _read("/proc/cpuinfo").splitlines():
            if line.startswith("model name"):
                cpu_model = line.split(":", 1)[1].strip()
                break
        hostname = _read(_host_path("/etc/hostname")) or socket.gethostname()
        return {
            "hostname": hostname,
            "os": osr.get("PRETTY_NAME", platform.system()),
            "kernel": platform.release(),
            "arch": platform.machine(),
            "cpu_model": cpu_model,
            "cpu_cores": psutil.cpu_count(logical=False),
            "cpu_threads": psutil.cpu_count(),
            "boot_time": psutil.boot_time(),
        }

    # -------------------------------------------------------------- sensors
    def _temps(self) -> tuple[list[dict], float | None]:
        out = []
        cpu_temp = None
        try:
            data = psutil.sensors_temperatures()
        except Exception:  # noqa: BLE001
            data = {}
        for chip, entries in data.items():
            for i, e in enumerate(entries):
                if e.current is None or e.current <= 0 or e.current > 150:
                    continue
                out.append({
                    "chip": chip,
                    "label": e.label or f"{chip} {i + 1}",
                    "current": round(e.current, 1),
                    "high": e.high,
                    "crit": e.critical,
                })
        for chip in ("coretemp", "k10temp", "zenpower", "cpu_thermal", "cpu-thermal", "soc_thermal"):
            vals = data.get(chip) or []
            pkg = [e.current for e in vals if e.label and ("Package" in e.label or "Tctl" in e.label or "Tdie" in e.label)]
            if pkg:
                cpu_temp = max(pkg)
                break
            if vals:
                cpu_temp = max(e.current for e in vals)
                break
        if cpu_temp is None and out:
            cpu_temp = max(t["current"] for t in out)
        return out, (round(cpu_temp, 1) if cpu_temp is not None else None)

    def _gpus(self) -> list[dict]:
        if not shutil.which("nvidia-smi"):
            return []
        q = "name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw,power.limit,fan.speed,driver_version"
        r = subprocess.run(["nvidia-smi", f"--query-gpu={q}", "--format=csv,noheader,nounits"],
                           capture_output=True, text=True, timeout=5)
        gpus = []
        for line in r.stdout.strip().splitlines():
            p = [x.strip() for x in line.split(",")]
            if len(p) < 9:
                continue

            def num(x):
                try:
                    return float(x)
                except ValueError:
                    return None
            gpus.append({
                "vendor": "nvidia", "name": p[0], "temp": num(p[1]), "util": num(p[2]),
                "mem_used": num(p[3]), "mem_total": num(p[4]), "power": num(p[5]),
                "power_limit": num(p[6]), "fan": num(p[7]), "driver": p[8],
            })
        return gpus

    # ---------------------------------------------------------------- disks
    def _disks(self) -> list[dict]:
        mounts_src = "/proc/1/mounts" if os.path.isdir(HOSTFS) else "/proc/mounts"
        seen = set()
        out = []
        for line in _read(mounts_src).splitlines():
            parts = line.split()
            if len(parts) < 3:
                continue
            dev, mp, fs = parts[0], parts[1].replace("\\040", " "), parts[2]
            if fs not in REAL_FS or mp.startswith(("/snap", "/boot/efi", "/var/lib/docker")):
                continue
            if dev in seen:
                continue
            seen.add(dev)
            try:
                u = psutil.disk_usage(_host_path(mp) if mp != "/" else (HOSTFS if os.path.isdir(HOSTFS) else "/"))
            except OSError:
                continue
            out.append({"device": dev, "mount": mp, "fs": fs, "total": u.total, "used": u.used,
                        "free": u.free, "percent": u.percent})
        return out

    @staticmethod
    def _physical_disks() -> set[str]:
        try:
            return {d for d in os.listdir("/sys/block") if not d.startswith(("loop", "ram", "zram", "dm-", "sr"))}
        except OSError:
            return set()

    # ---------------------------------------------------------------- users
    def _username(self, uid: int) -> str:
        if time.time() - self._uid_map_t > 300:
            m = {}
            for line in _read(_host_path("/etc/passwd")).splitlines():
                p = line.split(":")
                if len(p) > 2 and p[2].isdigit():
                    m[int(p[2])] = p[0]
            self._uid_map, self._uid_map_t = m, time.time()
        return self._uid_map.get(uid, str(uid))

    # ------------------------------------------------------------ processes
    def _processes(self) -> dict:
        procs = []
        ncpu = psutil.cpu_count() or 1
        threads = 0
        for p in psutil.process_iter(["pid", "name", "uids", "memory_info", "num_threads", "status", "create_time"]):
            try:
                cpu = p.cpu_percent(None)
                info = p.info
                threads += info.get("num_threads") or 0
                mi = info.get("memory_info")
                procs.append({
                    "pid": info["pid"],
                    "name": info.get("name") or "?",
                    "user": self._username(info["uids"].real) if info.get("uids") else "?",
                    "cpu": round(cpu / ncpu, 1),
                    "rss": mi.rss if mi else 0,
                    "status": info.get("status"),
                    "started": info.get("create_time"),
                    "_p": p,
                })
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                continue
        total_mem = psutil.virtual_memory().total
        by_cpu = sorted(procs, key=lambda x: x["cpu"], reverse=True)[:30]
        by_mem = sorted(procs, key=lambda x: x["rss"], reverse=True)[:30]
        chosen = {x["pid"]: x for x in by_cpu + by_mem}
        top = []
        for x in chosen.values():
            p = x.pop("_p")
            try:
                cmd = " ".join(p.cmdline())[:300]
            except (psutil.Error, OSError):
                cmd = ""
            x["cmd"] = cmd or x["name"]
            x["mem"] = round(x["rss"] / total_mem * 100, 2)
            top.append(x)
        for x in procs:
            x.pop("_p", None)
        return {"count": len(procs), "threads": threads, "top": top}

    # ------------------------------------------------------------ containers
    def _docker(self, path: str):
        if not os.path.exists(DOCKER_SOCK):
            return None
        with httpx.Client(transport=httpx.HTTPTransport(uds=DOCKER_SOCK), timeout=5) as c:
            r = c.get(f"http://docker{path}")
            r.raise_for_status()
            return r.json()

    def _cgroup_stats(self, cid: str) -> tuple[int | None, int | None, int | None]:
        """Devuelve (cpu_usage_usec, mem_bytes, mem_limit) leyendo cgroup v2 / v1."""
        for base in (f"/sys/fs/cgroup/system.slice/docker-{cid}.scope", f"/sys/fs/cgroup/docker/{cid}"):
            if os.path.isdir(base):
                usage = None
                for line in _read(f"{base}/cpu.stat").splitlines():
                    if line.startswith("usage_usec"):
                        usage = int(line.split()[1])
                mem = _read(f"{base}/memory.current")
                inactive = 0
                for line in _read(f"{base}/memory.stat").splitlines():
                    if line.startswith("inactive_file "):
                        inactive = int(line.split()[1])
                lim = _read(f"{base}/memory.max")
                return (usage,
                        max(int(mem) - inactive, 0) if mem.isdigit() else None,
                        int(lim) if lim.isdigit() else None)
        return None, None, None

    def _containers(self, dt: float) -> dict:
        data = self._docker("/containers/json?all=1")
        if data is None:
            return {"available": False, "items": []}
        ncpu = psutil.cpu_count() or 1
        items = []
        now = time.time()
        alive = set()
        for c in data:
            cid = c["Id"]
            alive.add(cid)
            status = c.get("Status", "")
            health = None
            for h in ("healthy", "unhealthy", "starting"):
                if f"({h})" in status or f"health: {h}" in status:
                    health = h
            ports = []
            for p in c.get("Ports") or []:
                if p.get("PublicPort"):
                    ip = p.get("IP", "")
                    if ip == "::":
                        continue
                    ports.append(f"{'' if ip in ('0.0.0.0', '') else ip + ':'}{p['PublicPort']}→{p['PrivatePort']}/{p['Type']}")
            cpu_pct = mem = mem_lim = None
            if c.get("State") == "running":
                usage, mem, mem_lim = self._cgroup_stats(cid)
                prev = self._prev_cg.get(cid)
                if usage is not None:
                    if prev and now > prev[0]:
                        cpu_pct = round((usage - prev[1]) / 1e6 / (now - prev[0]) / ncpu * 100, 1)
                    self._prev_cg[cid] = (now, usage)
            labels = c.get("Labels") or {}
            items.append({
                "id": cid[:12],
                "name": (c.get("Names") or ["/?"])[0].lstrip("/"),
                "image": c.get("Image", ""),
                "state": c.get("State"),
                "status": status,
                "health": health,
                "created": c.get("Created"),
                "ports": sorted(set(ports)),
                "project": labels.get("com.docker.compose.project"),
                "cpu": cpu_pct,
                "mem": mem,
                "mem_limit": mem_lim if mem_lim and mem_lim < (1 << 60) else None,
            })
        self._prev_cg = {k: v for k, v in self._prev_cg.items() if k in alive}
        items.sort(key=lambda x: (x["state"] != "running", x["name"]))
        info = self._cached("docker_info", 120, lambda: self._docker("/info")) or {}
        return {
            "available": True,
            "version": info.get("ServerVersion"),
            "images": info.get("Images"),
            "running": sum(1 for i in items if i["state"] == "running"),
            "total": len(items),
            "items": items,
        }

    # -------------------------------------------------------------- network
    def _tailscale(self):
        if not os.path.exists(TAILSCALE_SOCK):
            return None
        with httpx.Client(transport=httpx.HTTPTransport(uds=TAILSCALE_SOCK), timeout=5) as c:
            r = c.get("http://local-tailscaled.sock/localapi/v0/status",
                      headers={"Host": "local-tailscaled.sock"})
            r.raise_for_status()
            d = r.json()
        me = d.get("Self") or {}
        peers = []
        for p in (d.get("Peer") or {}).values():
            peers.append({
                "name": p.get("HostName"), "dns": (p.get("DNSName") or "").rstrip("."),
                "os": p.get("OS"), "ips": p.get("TailscaleIPs") or [], "online": p.get("Online", False),
                "last_seen": p.get("LastSeen"), "rx": p.get("RxBytes"), "tx": p.get("TxBytes"),
                "exit_node": p.get("ExitNode", False),
            })
        peers.sort(key=lambda x: (not x["online"], x["name"] or ""))
        return {
            "state": d.get("BackendState"),
            "version": d.get("Version"),
            "name": me.get("HostName"),
            "dns": (me.get("DNSName") or "").rstrip("."),
            "ips": me.get("TailscaleIPs") or [],
            "peers": peers,
        }

    @staticmethod
    def _public_ip():
        r = httpx.get("https://api.ipify.org?format=json", timeout=5)
        return r.json().get("ip")

    def _listening(self):
        out = {}
        names: dict[int, str] = {}
        for c in psutil.net_connections(kind="inet"):
            if c.status != psutil.CONN_LISTEN and c.type != socket.SOCK_DGRAM:
                continue
            if c.type == socket.SOCK_DGRAM and c.raddr:
                continue
            ip, port = c.laddr.ip, c.laddr.port
            proto = "tcp" if c.type == socket.SOCK_STREAM else "udp"
            pname = None
            if c.pid:
                if c.pid not in names:
                    try:
                        names[c.pid] = psutil.Process(c.pid).name()
                    except psutil.Error:
                        names[c.pid] = None
                pname = names[c.pid]
            key = (proto, port)
            e = out.setdefault(key, {"proto": proto, "port": port, "addrs": set(), "process": pname, "pid": c.pid})
            e["addrs"].add(ip)
            if pname and not e["process"]:
                e["process"], e["pid"] = pname, c.pid
        res = []
        for e in out.values():
            addrs = e["addrs"]
            if addrs & {"0.0.0.0", "::"}:
                scope = "todas"
            elif addrs <= {"127.0.0.1", "::1"} or all(a.startswith("127.") for a in addrs):
                scope = "local"
            else:
                scope = "específica"
            e["addrs"] = sorted(addrs)
            e["scope"] = scope
            res.append(e)
        res.sort(key=lambda x: (x["proto"], x["port"]))
        return res

    def _network(self, dt: float) -> dict:
        counters = psutil.net_io_counters(pernic=True)
        addrs = psutil.net_if_addrs()
        stats = psutil.net_if_stats()
        ifaces = []
        tot_rx = tot_tx = 0.0
        for name, cnt in counters.items():
            rx = tx = 0.0
            if self._prev_net and name in self._prev_net and dt > 0:
                p = self._prev_net[name]
                rx = max(cnt.bytes_recv - p.bytes_recv, 0) / dt
                tx = max(cnt.bytes_sent - p.bytes_sent, 0) / dt
            virtual = name.startswith(("veth", "docker", "br-", "virbr", "lo"))
            if not virtual:
                tot_rx += rx
                tot_tx += tx
            if name.startswith(HIDDEN_NIC_PREFIXES):
                continue
            ips = []
            mac = None
            for a in addrs.get(name, []):
                if a.family == socket.AF_INET:
                    ips.append(f"{a.address}/{_mask_bits(a.netmask)}")
                elif a.family == socket.AF_INET6 and not a.address.startswith("fe80"):
                    ips.append(a.address.split("%")[0])
                elif a.family == psutil.AF_LINK:
                    mac = a.address
            st = stats.get(name)
            ifaces.append({
                "name": name, "ips": ips, "mac": mac, "up": bool(st and st.isup),
                "speed": st.speed if st else 0, "mtu": st.mtu if st else 0,
                "rx": rx, "tx": tx, "rx_total": cnt.bytes_recv, "tx_total": cnt.bytes_sent,
                "virtual": virtual,
            })
        self._prev_net = counters
        ifaces.sort(key=lambda x: (x["virtual"], not x["up"], x["name"]))
        return {
            "rx": tot_rx, "tx": tot_tx, "interfaces": ifaces,
            "public_ip": self._cached("public_ip", 1800, self._public_ip) if PUBLIC_IP_LOOKUP else None,
            "tailscale": self._cached("tailscale", 15, self._tailscale),
            "listening": self._cached("listening", 15, self._listening) or [],
        }

    # ------------------------------------------------------------------ loop
    def collect(self) -> dict:
        now = time.time()
        dt = now - self._prev_t if self._prev_t else 0
        self._prev_t = now

        per_core = psutil.cpu_percent(percpu=True)
        cpu = round(sum(per_core) / len(per_core), 1) if per_core else 0
        freq = psutil.cpu_freq()
        vm = psutil.virtual_memory()
        sw = psutil.swap_memory()
        temps, cpu_temp = self._temps()
        gpus = self._cached("gpus", 0, self._gpus) or []

        phys = self._physical_disks()
        dio = psutil.disk_io_counters(perdisk=True) or {}
        dr = dw = 0.0
        disk_io = []
        for name, c in dio.items():
            if name not in phys:
                continue
            r = w = 0.0
            if self._prev_disk and name in self._prev_disk and dt > 0:
                p = self._prev_disk[name]
                r = max(c.read_bytes - p.read_bytes, 0) / dt
                w = max(c.write_bytes - p.write_bytes, 0) / dt
            dr += r
            dw += w
            disk_io.append({"name": name, "read": r, "write": w})
        self._prev_disk = dio

        net = self._network(dt)
        containers = self._cached("containers", 0, lambda: self._containers(dt)) or {"available": False, "items": []}
        processes = self._processes()
        disks = self._cached("disks", 30, self._disks) or []

        snap = {
            "time": now,
            "interval": INTERVAL,
            "system": {**self.static, "uptime": now - self.static["boot_time"],
                       "load": os.getloadavg(), "users": len(psutil.users())},
            "cpu": {"percent": cpu, "per_core": per_core,
                    "freq": round(freq.current) if freq else None,
                    "freq_max": round(freq.max) if freq and freq.max else None},
            "memory": {"total": vm.total, "used": vm.total - vm.available, "available": vm.available,
                       "cached": getattr(vm, "cached", 0) + getattr(vm, "buffers", 0),
                       "percent": vm.percent,
                       "swap_total": sw.total, "swap_used": sw.used, "swap_percent": sw.percent},
            "temps": temps,
            "cpu_temp": cpu_temp,
            "gpus": gpus,
            "disks": disks,
            "disk_io": {"read": dr, "write": dw, "devices": disk_io},
            "network": net,
            "containers": containers,
            "processes": processes,
        }
        g0 = gpus[0] if gpus else {}
        point = {
            "t": round(now), "cpu": cpu, "mem": vm.percent, "swap": sw.percent, "cpu_temp": cpu_temp,
            "gpu": g0.get("util"), "gpu_temp": g0.get("temp"),
            "net_rx": round(net["rx"]), "net_tx": round(net["tx"]), "disk_r": round(dr), "disk_w": round(dw),
        }
        snap["point"] = point
        snap["alerts"] = _alerts(snap)
        with self.lock:
            self.snapshot = snap
            if dt > 0:
                self.hist_1h.append(point)
                self._minute_buf.append(point)
                if now - self._minute_start >= 60:
                    self.hist_24h.append(_avg_points(self._minute_buf))
                    self._minute_buf = []
                    self._minute_start = now
        return snap

    def run(self) -> None:
        while not self._stop.is_set():
            t0 = time.time()
            try:
                self.collect()
            except Exception:  # noqa: BLE001
                log.exception("error recolectando")
            self._stop.wait(max(INTERVAL - (time.time() - t0), 0.5))

    def start(self) -> None:
        threading.Thread(target=self.run, daemon=True, name="collector").start()

    def get_snapshot(self) -> dict:
        with self.lock:
            return self.snapshot

    def get_history(self, rng: str) -> list[dict]:
        with self.lock:
            return list(self.hist_24h if rng == "24h" else self.hist_1h)


def _mask_bits(mask: str | None) -> int:
    if not mask:
        return 32
    try:
        return sum(bin(int(o)).count("1") for o in mask.split("."))
    except ValueError:
        return 32


def _avg_points(pts: list[dict]) -> dict:
    out = {"t": pts[-1]["t"]}
    for f in HISTORY_FIELDS:
        vals = [p[f] for p in pts if p.get(f) is not None]
        out[f] = round(sum(vals) / len(vals), 1) if vals else None
    return out


def _alerts(s: dict) -> list[dict]:
    a = []

    def add(level, msg, section, ref=None):
        # section/ref permiten a la UI llevar al usuario directo al dato
        a.append({"level": level, "msg": msg, "section": section, "ref": ref})
    if s["cpu"]["percent"] >= 90:
        add("crit", f"CPU al {s['cpu']['percent']:.0f}%", "processes")
    m = s["memory"]
    if m["percent"] >= 90:
        add("crit", f"RAM al {m['percent']:.0f}%", "processes")
    elif m["percent"] >= 80:
        add("warn", f"RAM al {m['percent']:.0f}%", "processes")
    if m["swap_total"] and m["swap_percent"] >= 80:
        add("warn", f"Swap al {m['swap_percent']:.0f}%", "processes")
    if s["cpu_temp"] and s["cpu_temp"] >= 85:
        add("crit", f"CPU a {s['cpu_temp']:.0f}°C", "hardware")
    elif s["cpu_temp"] and s["cpu_temp"] >= 75:
        add("warn", f"CPU a {s['cpu_temp']:.0f}°C", "hardware")
    for g in s["gpus"]:
        if g.get("temp") and g["temp"] >= 83:
            add("warn", f"GPU a {g['temp']:.0f}°C", "hardware")
    for d in s["disks"]:
        if d["percent"] >= 90:
            add("crit", f"Disco {d['mount']} al {d['percent']:.0f}%", "storage", d["mount"])
        elif d["percent"] >= 80:
            add("warn", f"Disco {d['mount']} al {d['percent']:.0f}%", "storage", d["mount"])
    for c in s["containers"].get("items", []):
        if c["health"] == "unhealthy":
            add("crit", f"Contenedor {c['name']} unhealthy", "containers", c["name"])
        elif c["state"] in ("restarting", "dead"):
            add("crit", f"Contenedor {c['name']} {c['state']}", "containers", c["name"])
        elif c["state"] == "exited" and "Exited (0)" not in (c["status"] or ""):
            add("warn", f"Contenedor {c['name']} detenido con error", "containers", c["name"])
    return a


def summary(s: dict) -> dict:
    """Resumen corto para la vista general de nodos."""
    if not s:
        return {}
    root = next((d for d in s["disks"] if d["mount"] == "/"), s["disks"][0] if s["disks"] else None)
    g0 = s["gpus"][0] if s["gpus"] else None
    return {
        "hostname": s["system"]["hostname"], "os": s["system"]["os"], "uptime": s["system"]["uptime"],
        "cpu": s["cpu"]["percent"], "mem": s["memory"]["percent"], "swap": s["memory"]["swap_percent"],
        "disk": root["percent"] if root else None, "cpu_temp": s["cpu_temp"],
        "gpu": g0 and g0.get("util"), "gpu_temp": g0 and g0.get("temp"),
        "net_rx": s["network"]["rx"], "net_tx": s["network"]["tx"],
        "containers_running": s["containers"].get("running"), "containers_total": s["containers"].get("total"),
        "load": s["system"]["load"], "threads": s["system"]["cpu_threads"],
        "ts_ip": ((s["network"].get("tailscale") or {}).get("ips") or [None])[0],
        "alerts": s["alerts"], "time": s["time"],
    }


if __name__ == "__main__":
    c = Collector()
    c.collect()
    time.sleep(1)
    print(json.dumps(c.collect(), indent=1, default=str)[:4000])
