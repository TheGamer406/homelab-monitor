"use strict";
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const enc = encodeURIComponent;

// ---------------------------------------------------------------- formato
function fmtBytes(b, dec = 1) {
  if (b == null || isNaN(b)) return "—";
  const u = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  while (Math.abs(b) >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(i === 0 ? 0 : b >= 100 ? 0 : dec)} ${u[i]}`;
}
const fmtRate = (b) => (b == null ? "—" : fmtBytes(b) + "/s");
const fmtPct = (v, d = 0) => (v == null ? "—" : `${(+v).toFixed(d)}%`);
const fmtTemp = (v) => (v == null ? "—" : `${Math.round(v)}°C`);
function fmtDur(s) {
  if (s == null || isNaN(s)) return "—";
  s = Math.max(Math.floor(s), 0);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m`;
  return `${s}s`;
}
function fmtAgo(ts) {
  if (!ts) return "—";
  const t = typeof ts === "string" ? Date.parse(ts) / 1000 : ts;
  if (!t || t < 0) return "—";
  return "hace " + fmtDur(Date.now() / 1000 - t);
}
const fmtTime = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const fmtDate = (t) => new Date(t * 1000).toLocaleString();
const lvl = (v, w, c) => (v == null ? "" : v >= c ? "crit" : v >= w ? "warn" : "");
const bar = (v, w = 75, c = 90) => `<div class="bar"><i class="${lvl(v, w, c)}" style="width:${Math.min(Math.max(v || 0, 0), 100)}%"></i></div>`;
const copy = (v, label = v) => (v ? `<span class="copy" data-copy="${esc(v)}" title="Copiar">${esc(label)}</span>` : '<span class="dim">—</span>');
const dash = '<span class="dim">—</span>';

// ------------------------------------------------------------------ iconos
const ICONS = {
  overview: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  alerts: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  history: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 6-6"/>',
  containers: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  processes: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  network: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  ports: '<path d="M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4"/>',
  tailscale: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="m8.2 10.8 7.6-3.6M8.2 13.2l7.6 3.6"/>',
  storage: '<path d="M22 12H2M5.5 5h13l3.5 7v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z"/><path d="M6 16h.01M10 16h.01"/>',
  hardware: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  warn: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  chev: '<path d="m9 6 6 6-6 6"/>',
  pin: '<path d="M12 21s-7-6.3-7-12a7 7 0 0 1 14 0c0 5.7-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  temp: '<path d="M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0z"/>',
  gpu: '<rect x="2" y="7" width="20" height="11" rx="2"/><circle cx="8" cy="12.5" r="2.5"/><circle cx="16" cy="12.5" r="2.5"/><path d="M6 18v3"/>',
  memory: '<rect x="3" y="7" width="18" height="10" rx="1.5"/><path d="M7 7v10M11 7v10M15 7v10M3 20h18"/>',
  folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  cog: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  play: '<path d="m6 4 14 8-14 8z"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  restart: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
  edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
  refresh: '<path d="M21 12a9 9 0 0 1-15 6.7L3 16"/><path d="M3 12a9 9 0 0 1 15-6.7L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  logs: '<path d="M4 4h16v16H4z"/><path d="M8 9h8M8 13h8M8 17h5"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  send: '<path d="M22 2 11 13M22 2l-7 20-4-9-9-4z"/>',
  cube: '<path d="M21 7.5 12 3 3 7.5v9L12 21l9-4.5z"/><path d="m3 7.5 9 4.5 9-4.5M12 12v9"/>',
  heart: '<path d="M12 21s-7.5-4.6-9.5-9.3C1.1 8.4 3 5 6.4 5c2 0 3.6 1.2 4.6 2.7h2C14 6.2 15.6 5 17.6 5 21 5 22.9 8.4 21.5 11.7 19.5 16.4 12 21 12 21z"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><path d="m6.3 6.3 2.4 2.4M15.3 15.3l2.4 2.4M6.3 17.7l2.4-2.4M15.3 8.7l2.4-2.4"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
};
const icon = (k, cls = "") => `<svg viewBox="0 0 24 24" class="${cls}">${ICONS[k] || ""}</svg>`;

const SECTIONS = [
  { id: "overview", label: "Resumen", icon: "overview" },
  { id: "alerts", label: "Alertas", icon: "alerts" },
  { id: "history", label: "Historial", icon: "history" },
  { id: "containers", label: "Contenedores", icon: "containers" },
  { id: "processes", label: "Procesos", icon: "processes" },
  { id: "network", label: "Red", icon: "network" },
  { id: "ports", label: "Puertos", icon: "ports" },
  { id: "tailscale", label: "Tailscale", icon: "tailscale" },
  { id: "storage", label: "Almacenamiento", icon: "storage" },
  { id: "hardware", label: "Hardware", icon: "hardware" },
];
SECTIONS.forEach((s, i) => (s.key = String((i + 1) % 10)));
// Secciones de gestión (solo admins). manage.js añade sus páginas.
const MANAGE = [
  { id: "files", label: "Archivos", icon: "folder", cap: "files" },
  { id: "services", label: "Servicios", icon: "cog", cap: "services" },
  { id: "firewall", label: "Firewall", icon: "shield", cap: "firewall" },
  { id: "audit", label: "Registro", icon: "list", cap: "audit" },
  { id: "users", label: "Usuarios", icon: "user", cap: "users" },
  { id: "mail", label: "Correo", icon: "mail", cap: "mail" },
  { id: "minecraft", label: "Minecraft", icon: "cube", cap: "minecraft", group: "games" },
  { id: "ai", label: "Claude Code", icon: "spark", cap: "ai", group: "ai" },
  { id: "project", label: "Proyecto", icon: "list", cap: "users", hidden: true },  // se abre desde tu usuario
];
const secById = (id) => SECTIONS.find((s) => s.id === id) || MANAGE.find((s) => s.id === id);
// permisos de la persona conectada (los aplica el servidor; aquí solo se adapta la interfaz)
const perms = () => state.me?.perms || { role: "", view: [], manage: [] };
const isAdmin = () => perms().role === "admin";
const can = (cap) => perms().manage.includes(cap);
const anyManage = () => perms().manage.some((c) => !["audit", "users", "mail"].includes(c));
// grupos plegables de la barra lateral (se recuerda cuáles están cerrados)
const SIDE_GROUPS = [
  { id: "monitor", label: "Monitor" },
  { id: "manage", label: "Gestión" },
  { id: "games", label: "Juegos" },
  { id: "ai", label: "IA" },
];
const sideClosed = new Set(JSON.parse(localStorage.getItem("hm-side") || "[]"));
const saveSide = () => localStorage.setItem("hm-side", JSON.stringify([...sideClosed]));
const sees = (sec) => {
  const m = MANAGE.find((x) => x.id === sec);
  return m ? can(m.cap) : perms().view.includes(sec);
};
const ROLE_ES = { admin: "admin", operator: "operador", viewer: "lectura", personalizado: "a medida" };

// ----------------------------------------------------------------- estado
const saved = JSON.parse(localStorage.getItem("hm-prefs") || "{}");
const state = {
  nodes: [],
  nodeId: null,
  sec: "overview",
  snap: null,
  hist: [],
  cHist: {},
  alertLog: [],
  prevAlerts: null,
  range: saved.range || "1h",
  paused: false,
  drawer: null,
  pendingRef: null,
  f: { containers: "", processes: "", ports: "", tailscale: "" },
  cState: "all",
  cGroup: saved.cGroup ?? false,
  portScope: "all",
  tsOnline: "all",
  showVirtual: false,
  sort: Object.assign({
    containers: { k: "name", d: 1 },
    processes: { k: "cpu", d: -1 },
    ports: { k: "port", d: 1 },
    tailscale: { k: "online", d: -1 },
  }, saved.sort || {}),
  timers: [],
  me: null,
  exec: null,
};
const savePrefs = () => localStorage.setItem("hm-prefs", JSON.stringify({ range: state.range, cGroup: state.cGroup, sort: state.sort }));

async function api(path) {
  const r = await fetch(path, { cache: "no-store" });
  if (r.status === 401) { showLogin(); throw new Error("401"); }
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

// ------------------------------------------------------------------ login
function showLogin(msg = "") {
  stopTimers();
  $("#login").hidden = false;
  $("#loginMsg").textContent = msg;
  $("#loginMsg").hidden = !msg;
  $("#loginGithub").hidden = $("#loginOr").hidden = !state.me?.github;
  setTimeout(() => $("#loginUser")?.focus(), 0);
}
async function doLogin(e) {
  e.preventDefault();
  const btn = $("#loginBtn");
  btn.disabled = true;
  try {
    const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json", "X-Homelab": "1" },
      body: JSON.stringify({ username: $("#loginUser").value.trim(), password: $("#loginPass").value }) });
    if (r.ok) { location.reload(); return; }
    const d = await r.json().catch(() => ({}));
    showLogin(d.detail || `Error ${r.status}`);
    $("#loginPass").value = "";
    $("#loginPass").focus();
  } finally { btn.disabled = false; }
}
async function doLogout() {
  await fetch("/api/logout", { method: "POST", headers: { "X-Homelab": "1" } });
  location.reload();
}

function beat(ok) {
  const p = $("#pulse");
  p.classList.toggle("err", !ok);
  if (ok) { p.classList.add("beat"); setTimeout(() => p.classList.remove("beat"), 350); }
  $("#lastUpdate").textContent = ok ? new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "sin conexión";
}

function toast(msg, err = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("err", err);
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), err ? 5000 : 1800);
}

async function copyText(v) {
  try { await navigator.clipboard.writeText(v); } catch {
    const ta = document.createElement("textarea");
    ta.value = v; document.body.appendChild(ta); ta.select();
    document.execCommand("copy"); ta.remove();
  }
  toast(`Copiado: ${v.length > 48 ? v.slice(0, 48) + "…" : v}`);
}

// ------------------------------------------------------------------ router
function parseHash() {
  const parts = location.hash.slice(1).split("/").filter(Boolean);
  if (parts[0] !== "n" || !parts[1]) return { node: null };
  const sec = secById(parts[2]) ? parts[2] : "overview";
  return { node: decodeURIComponent(parts[1]), sec, ref: parts[3] ? decodeURIComponent(parts[3]) : null };
}
const href = (sec, ref) => `#/n/${enc(state.nodeId || "local")}/${sec}${ref != null ? "/" + enc(ref) : ""}`;

function stopTimers() { state.timers.forEach(clearInterval); state.timers = []; }

async function route() {
  document.body.classList.remove("nav-open");
  const r = parseHash();
  if (!r.node) { stopTimers(); state.nodeId = null; closeDrawer(); return showNodesOverview(); }
  const changed = r.node !== state.nodeId;
  state.sec = r.sec;
  state.pendingRef = r.ref;
  if (changed) {
    stopTimers();
    closeDrawer();
    Object.assign(state, { nodeId: r.node, exec: null, snap: null, hist: [], cHist: {}, alertLog: [], prevAlerts: null });
    window.scrollTo(0, 0);
    renderShell();
    loadNodes();
    await Promise.all([refreshNode(), loadHistory(), checkExecutor()]);
    state.timers.push(setInterval(refreshNode, 3000), setInterval(loadNodes, 10000),
      setInterval(() => state.range === "24h" && loadHistory(), 60000));
  } else {
    window.scrollTo(0, 0);
    renderShell();
    update();
  }
}
window.addEventListener("hashchange", route);

const EXECUTOR_API = 4;  // versión de ejecutor que espera esta interfaz (ver executor/app.py)

async function checkExecutor() {
  if (!anyManage()) { state.exec = null; return; }
  const id = state.nodeId;
  const before = state.exec;
  try {
    const r = await fetch(`/api/nodes/${enc(id)}/x/ping`, { cache: "no-store" });
    const d = await r.json();
    if (id !== state.nodeId) return;
    state.exec = r.ok ? { ok: true, ...d, outdated: (d.api || 1) < EXECUTOR_API } : { ok: false, error: d.detail };
  } catch (e) { state.exec = { ok: false, error: e.message }; }
  renderSidebar();
  // la página pudo cargarse antes de saber si hay ejecutor («Comprobando…»): recargarla
  if (LOADERS[state.sec] && (!state.exec.ok || !before?.ok)) LOADERS[state.sec]();
}

async function loadNodes() {
  try { state.nodes = await api("/api/nodes"); beat(true); } catch { beat(false); }
  renderSidebar();
}

function nodeStatus(n) {
  if (!n.online) return "off";
  const a = n.summary?.alerts || [];
  if (a.some((x) => x.level === "crit")) return "crit";
  if (a.some((x) => x.level === "warn")) return "warn";
  return "ok";
}

// ---------------------------------------------------------------- sidebar
function renderSidebar() {
  const multi = state.nodes.length > 1;
  $("#nodesLabel").style.display = multi ? "" : "none";
  $("#nodeList").innerHTML = !multi ? "" :
    `<a class="nav-item ${state.nodeId ? "" : "on"}" href="#/">${icon("overview")}<span class="lbl">Vista general</span></a>` +
    state.nodes.map((n) => `<a class="nav-item ${state.nodeId === n.id ? "on" : ""}" href="#/n/${enc(n.id)}/${state.nodeId ? state.sec : "overview"}"><span class="dot ${nodeStatus(n)}"></span><span class="lbl">${esc(n.name)}</span></a>`).join("");

  const s = state.snap;
  const badges = {};
  if (s && state.nodeId) {
    const al = s.alerts || [];
    if (al.length) badges.alerts = [al.length, al.some((a) => a.level === "crit") ? "crit" : "warn"];
    const c = s.containers;
    if (c.available) badges.containers = [`${c.running}/${c.total}`, cWorst(c.items)];
    badges.processes = [s.processes.count, ""];
    badges.ports = [(s.network.listening || []).length, ""];
    const ts = s.network.tailscale;
    if (ts) badges.tailscale = [`${ts.peers.filter((p) => p.online).length}/${ts.peers.length}`, ""];
    const fullDisk = s.disks.some((d) => d.percent >= 90) ? "crit" : s.disks.some((d) => d.percent >= 80) ? "warn" : "";
    if (fullDisk) badges.storage = ["!", fullDisk];
  }
  const nid = enc(state.nodeId || state.nodes[0]?.id || "local");
  const item = (x) => {
    const b = badges[x.id];
    const right = b ? `<span class="badge ${b[1]}">${b[0]}</span>` : x.key ? `<span class="key">${x.key}</span>` : "";
    return `<a class="nav-item ${state.nodeId && state.sec === x.id ? "on" : ""}" href="#/n/${nid}/${x.id}">${icon(x.icon)}<span class="lbl">${x.label}</span>${right}</a>`;
  };
  const execBadge = !state.exec ? "" : `<span class="badge ${state.exec.ok && !state.exec.outdated ? "" : "warn"}" title="${!state.exec.ok ? esc(state.exec.error || "") : state.exec.outdated ? "El ejecutor está desactualizado: docker compose --profile manage up -d" : "Ejecutor activo"}">${!state.exec.ok ? "inactiva" : state.exec.outdated ? "actualizar" : "activa"}</span>`;
  const groups = {
    monitor: SECTIONS.filter((x) => sees(x.id)),
    manage: MANAGE.filter((x) => sees(x.id) && !x.hidden && !x.group),
    games: MANAGE.filter((x) => sees(x.id) && !x.hidden && x.group === "games"),
    ai: MANAGE.filter((x) => sees(x.id) && !x.hidden && x.group === "ai"),
  };
  const shown = SIDE_GROUPS.filter((g) => groups[g.id].length);
  $("#sideAll").hidden = shown.length < 2;
  $("#sideAll").textContent = shown.every((g) => sideClosed.has(g.id)) ? "Abrir todo" : "Cerrar todo";
  $("#menu").innerHTML = shown.map((g) => {
    const closed = sideClosed.has(g.id);
    // cerrado: solo se ve la sección en la que estás (si es de este grupo)
    const items = groups[g.id].filter((x) => !closed || (state.nodeId && state.sec === x.id));
    return `<div class="side-group ${closed ? "closed" : ""}">
      <button type="button" class="side-label side-toggle" data-side-group="${g.id}" aria-expanded="${!closed}">
        ${icon("chev", "chev")}<span>${g.label}</span>${g.id === "manage" ? execBadge : ""}${closed ? `<span class="n">${groups[g.id].length}</span>` : ""}
      </button>
      <div class="side-items">${items.map(item).join("")}</div></div>`;
  }).join("");
  const me = state.me;
  const role = perms().role;
  $("#who").classList.toggle("link-who", isAdmin());
  $("#who").onclick = isAdmin() ? () => (location.hash = `#/n/${enc(state.nodeId || state.nodes[0]?.id || "local")}/project`) : null;
  $("#who").innerHTML = !me ? "" : `${icon("user")}<span class="lbl">${esc(me.name || me.login || "Invitado")}</span><span class="badge ${role === "admin" ? "ok" : ""}">${esc(ROLE_ES[role] || role || "—")}</span>`;
  $("#who").title = `${me?.login || ""} · ${{ local: "cuenta del panel", linux: "usuario del servidor", github: "GitHub" }[me?.method] || ""}`;
  $("#authBtn").hidden = !me?.perms;
  $("#pwBtn").hidden = me?.method !== "local";
}

function renderTop() {
  const crumbs = $("#crumbs");
  if (!state.nodeId) { crumbs.innerHTML = "<b>Vista general</b>"; $("#topAlerts").innerHTML = ""; return; }
  const n = state.nodes.find((x) => x.id === state.nodeId);
  const name = state.snap?.system?.hostname || n?.name || state.nodeId;
  crumbs.innerHTML = `<span>${esc(name)}</span><span class="sep">/</span><b>${secById(state.sec).label}</b>`;
  const al = state.snap?.alerts || [];
  $("#topAlerts").innerHTML = !state.snap ? "" : al.length
    ? `<a class="chip ${al.some((a) => a.level === "crit") ? "crit" : "warn"}" href="${href("alerts")}">${icon("warn", "").replace("<svg", '<svg width="13" height="13"')} ${al.length} alerta${al.length > 1 ? "s" : ""}</a>`
    : `<span class="chip ok">● Todo en orden</span>`;
}

// ------------------------------------------------------- vista de nodos
async function showNodesOverview() {
  await loadNodes();
  if (state.nodes.length === 1) { location.replace(`#/n/${enc(state.nodes[0].id)}/overview`); return; }
  renderTop();
  renderNodesOverview();
  state.timers.push(setInterval(async () => { await loadNodes(); renderNodesOverview(); }, 4000));
}

function renderNodesOverview() {
  const online = state.nodes.filter((n) => n.online).length;
  $("#view").innerHTML = `
    <div class="page-head"><div><h1>Homelab</h1><p>${online} de ${state.nodes.length} nodos en línea</p></div></div>
    <div class="nodes">${state.nodes.map(nodeCard).join("")}</div>
    <div class="hint">Para añadir un nodo: corre <code>docker-compose.agent.yml</code> en la máquina y agrégala en <code>config/nodes.yml</code>.</div>`;
}

function nodeCard(n) {
  const s = n.summary || {};
  const m = (label, val, txt, w, c) => `<div class="nc-m"><div class="top"><span>${label}</span><b>${txt}</b></div>${bar(val, w, c)}</div>`;
  const alerts = (s.alerts || []).slice(0, 3).map((a) => `<span class="chip ${a.level}">${esc(a.msg)}</span>`).join(" ");
  return `<a class="node-card ${n.online ? "" : "off"}" href="#/n/${enc(n.id)}/overview">
    <div class="nc-top"><h3><span class="dot ${nodeStatus(n)}"></span>${esc(n.name)}</h3>${n.local ? '<span class="chip">hub</span>' : ""}</div>
    <div class="nc-sub">${n.online ? esc(`${s.os || ""} · ${s.ts_ip || ""} · up ${fmtDur(s.uptime)}`) : esc("sin conexión" + (n.error ? ` — ${n.error}` : ""))}</div>
    ${n.online ? `<div class="nc-metrics">
      ${m("CPU", s.cpu, fmtPct(s.cpu), 75, 90)}
      ${m("RAM", s.mem, fmtPct(s.mem), 80, 90)}
      ${m("Disco /", s.disk, fmtPct(s.disk), 80, 90)}
      ${m("Temp CPU", s.cpu_temp, fmtTemp(s.cpu_temp), 75, 85)}
    </div>
    <div class="nc-foot">
      <span>contenedores <b>${s.containers_running ?? "—"}</b>/${s.containers_total ?? "—"}</span>
      <span>↓ <b>${fmtRate(s.net_rx)}</b></span><span>↑ <b>${fmtRate(s.net_tx)}</b></span>
      ${s.gpu != null ? `<span>GPU <b>${fmtPct(s.gpu)}</b> ${fmtTemp(s.gpu_temp)}</span>` : ""}
    </div>${alerts ? `<div style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap">${alerts}</div>` : ""}` : ""}
  </a>`;
}

// ------------------------------------------------------------ datos nodo
async function refreshNode(force = false) {
  if ((state.paused || document.hidden) && !force) return;
  const id = state.nodeId;
  try {
    const s = await api(`/api/nodes/${enc(id)}/snapshot`);
    if (id !== state.nodeId) return;
    state.snap = s;
    const last = state.hist[state.hist.length - 1];
    if (state.range === "1h" && s.point && (!last || s.point.t > last.t)) {
      state.hist.push(s.point);
      const max = 3600 / (s.interval || 3);
      if (state.hist.length > max) state.hist.splice(0, state.hist.length - max);
    }
    trackContainers(s);
    trackAlerts(s);
    beat(true);
    update();
  } catch {
    beat(false);
    if (!state.snap) $("#view").innerHTML = `<div class="big-empty">${icon("warn")}<b>Nodo sin conexión</b>No se pudo obtener datos de este nodo.</div>`;
  }
}

async function loadHistory() {
  const id = state.nodeId;
  try {
    const h = await api(`/api/nodes/${enc(id)}/history?range=${state.range}`);
    if (id !== state.nodeId) return;
    state.hist = Array.isArray(h) ? h : [];
    drawCharts();
  } catch { /* noop */ }
}

function trackContainers(s) {
  const t = s.time;
  for (const c of s.containers.items || []) {
    if (c.state !== "running") continue;
    const h = (state.cHist[c.name] ||= []);
    if (!h.length || h[h.length - 1].t < t) h.push({ t, cpu: c.cpu, mem: c.mem });
    if (h.length > 200) h.shift();
  }
}

function trackAlerts(s) {
  const cur = new Map((s.alerts || []).map((a) => [a.msg, a]));
  if (state.prevAlerts) {
    for (const [msg, a] of cur) if (!state.prevAlerts.has(msg)) state.alertLog.unshift({ t: s.time, kind: "new", ...a });
    for (const [msg, a] of state.prevAlerts) if (!cur.has(msg)) state.alertLog.unshift({ t: s.time, kind: "resolved", ...a });
  } else {
    for (const a of cur.values()) state.alertLog.unshift({ t: s.time, kind: "active", ...a });
  }
  state.alertLog.length = Math.min(state.alertLog.length, 100);
  state.prevAlerts = cur;
}

// --------------------------------------------------------- render global
function renderShell() {
  renderSidebar();
  renderTop();
  if (!sees(state.sec)) {
    $("#view").innerHTML = `<div class="big-empty">${icon("shield")}<b>No tienes acceso a esta sección</b>Pide a un administrador que te dé permiso.</div>`;
    return;
  }
  const tpl = SHELLS[state.sec];
  $("#view").innerHTML = tpl ? tpl() : "";
  bindShell();
  if (LOADERS[state.sec]) { LOADERS[state.sec](); return; }
  if (!state.snap) $("#view").insertAdjacentHTML("beforeend", `<div class="empty" id="loading">Cargando…</div>`);
}
// páginas que no dependen del snapshot (las rellena manage.js)
const LOADERS = {};

function update() {
  const s = state.snap;
  if (!s) return;
  $("#loading")?.remove();
  renderSidebar();
  renderTop();
  document.title = `${s.system.hostname} · ${secById(state.sec).label}`;
  if (sees(state.sec)) FILLS[state.sec]?.(s);
  if (state.drawer) renderDrawer();
  if (state.pendingRef != null) {
    const ref = state.pendingRef;
    state.pendingRef = null;
    focusRef(state.sec, ref);
  }
}

function focusRef(sec, ref) {
  const types = { containers: "container", processes: "process", ports: "port", tailscale: "peer", network: "iface" };
  const row = $$(`[data-open], [data-ref]`).find((el) => (el.dataset.ref ?? el.dataset.open.split(":").slice(1).join(":")) === ref);
  if (row) {
    row.scrollIntoView({ block: "center", behavior: "smooth" });
    row.classList.add("flash");
  }
  if (types[sec]) openDrawer(types[sec], ref);
}

// --------------------------------------------------------------- helpers
const toolbarSearch = (key, ph) => `<label class="search">${icon("search")}<input type="search" data-filter="${key}" placeholder="${ph}" value="${esc(state.f[key])}" autocomplete="off"></label>`;
const seg = (id, opts, cur) => `<div class="seg" id="${id}">${opts.map(([v, l]) => `<button data-v="${v}" class="${v === cur ? "on" : ""}">${l}</button>`).join("")}</div>`;
const th = (tbl, k, label, cls = "") => {
  const s = state.sort[tbl];
  return `<th data-sort="${k}" data-tbl="${tbl}" class="${cls} ${s?.k === k ? "sorted" + (s.d > 0 ? " asc" : "") : ""}">${label}</th>`;
};
function sortItems(tbl, items, getters = {}) {
  const { k, d } = state.sort[tbl];
  const g = getters[k] || ((x) => x[k]);
  return [...items].sort((a, b) => {
    let va = g(a), vb = g(b);
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === "string") return va.localeCompare(vb, undefined, { numeric: true }) * d;
    return (va - vb) * d;
  });
}
const match = (q, ...fields) => !q || q.split(/\s+/).every((t) => fields.join(" ").toLowerCase().includes(t));

function bindShell() {
  $$("[data-filter]").forEach((inp) => (inp.oninput = (e) => { state.f[inp.dataset.filter] = e.target.value.toLowerCase(); update(); }));
  $$("th[data-sort]").forEach((h) => (h.onclick = () => {
    const tbl = h.dataset.tbl, k = h.dataset.sort, cur = state.sort[tbl];
    state.sort[tbl] = { k, d: cur.k === k ? -cur.d : (["name", "port", "proto", "user", "image", "os"].includes(k) ? 1 : -1) };
    savePrefs();
    $$(`th[data-tbl="${tbl}"]`).forEach((x) => {
      x.classList.toggle("sorted", x.dataset.sort === k);
      x.classList.toggle("asc", x.dataset.sort === k && state.sort[tbl].d > 0);
    });
    update();
  }));
  const segBind = (id, fn) => { const el = $(id); if (el) el.onclick = (e) => { const b = e.target.closest("button"); if (!b) return; $$("button", el).forEach((x) => x.classList.toggle("on", x === b)); fn(b.dataset.v); }; };
  segBind("#cState", (v) => { state.cState = v; update(); });
  segBind("#cGroup", (v) => { state.cGroup = v === "1"; savePrefs(); update(); });
  segBind("#pSort", (v) => { state.sort.processes = { k: v, d: -1 }; savePrefs(); renderShell(); update(); });
  segBind("#portScope", (v) => { state.portScope = v; update(); });
  segBind("#tsOnline", (v) => { state.tsOnline = v; update(); });
  segBind("#ifVirtual", (v) => { state.showVirtual = v === "1"; update(); });
  segBind("#rangeSeg", (v) => { state.range = v; savePrefs(); loadHistory(); });
}

// --------------------------------------------------------------- shells
const SHELLS = {
  overview: () => `
    <div class="page-head"><div><h1 id="o-host">—</h1><div class="meta" id="o-meta"></div></div></div>
    <div id="o-banner"></div>
    <div class="kpis" id="o-kpis"></div>
    <div class="grid-ov" style="margin-top:14px">
      <div class="card"><div class="card-title">Datos rápidos <span class="count">clic para copiar</span></div><div class="facts" id="o-facts"></div></div>
      <div class="stack">
        ${sees("containers") ? `<div class="card table-wrap"><div class="card-title pad">Contenedores con más uso <a class="link" href="${href("containers")}">Ver todos →</a></div><table class="tbl" id="o-cont"></table></div>` : ""}
        ${sees("processes") ? `<div class="card table-wrap"><div class="card-title pad">Procesos con más CPU <a class="link" href="${href("processes")}">Ver todos →</a></div><table class="tbl" id="o-proc"></table></div>` : ""}
      </div>
    </div>`,

  alerts: () => `
    <div class="page-head"><div><h1>Alertas</h1><p>Lo que ahora mismo necesita atención, y lo que pasó desde que abriste esta página.</p></div></div>
    <div id="a-now"></div>
    <div class="sec-title"><h2>Actividad en esta sesión</h2></div>
    <div class="card table-wrap"><table class="tbl" id="a-log"></table></div>
    <div class="sec-title"><h2>Umbrales</h2></div>
    <div class="card table-wrap"><table class="tbl thresholds">
      <thead><tr><th>Métrica</th><th>Aviso</th><th>Crítico</th></tr></thead><tbody>
      <tr><td>CPU</td><td>—</td><td>≥ 90%</td></tr><tr><td>RAM</td><td>≥ 80%</td><td>≥ 90%</td></tr>
      <tr><td>Swap</td><td>≥ 80%</td><td>—</td></tr><tr><td>Temperatura CPU</td><td>≥ 75°C</td><td>≥ 85°C</td></tr>
      <tr><td>Temperatura GPU</td><td>≥ 83°C</td><td>—</td></tr><tr><td>Disco</td><td>≥ 80%</td><td>≥ 90%</td></tr>
      <tr><td>Contenedores</td><td>salió con error</td><td>unhealthy · restarting · dead</td></tr></tbody></table></div>`,

  history: () => `
    <div class="page-head"><div><h1>Historial</h1><p>Pasa el ratón sobre una gráfica para ver el valor exacto.</p></div>
      ${seg("rangeSeg", [["1h", "Última hora"], ["24h", "Últimas 24 h"]], state.range)}</div>
    <div class="charts big">
      ${["usage", "temp", "net", "disk"].map((k) => `<div class="card chart-card"><div class="card-title">${CHARTS[k].title} <span class="legend" data-legend="${k}"></span></div><canvas data-chart="${k}"></canvas><div class="stat-line" data-stats="${k}"></div></div>`).join("")}
    </div>`,

  containers: () => `
    <div class="page-head"><div><h1>Contenedores</h1><p id="c-sum"></p></div></div>
    <div class="toolbar">
      ${toolbarSearch("containers", "Nombre, imagen, proyecto, puerto…")}
      <span id="cStateWrap"></span>
      <span class="grow"></span>
      ${seg("cGroup", [["0", "Lista"], ["1", "Por proyecto"]], state.cGroup ? "1" : "0")}
    </div>
    <div class="card table-wrap"><table class="tbl"><thead><tr>
      ${th("containers", "name", "Nombre")}${th("containers", "state", "Estado")}${th("containers", "image", "Imagen", "hide-sm")}<th class="hide-sm">Puertos</th>${th("containers", "cpu", "CPU", "num")}${th("containers", "mem", "Memoria", "num")}<th class="chev"></th>
    </tr></thead><tbody id="c-body"></tbody></table></div>`,

  processes: () => `
    <div class="page-head"><div><h1>Procesos</h1><p id="p-sum"></p></div></div>
    <div class="toolbar">
      ${toolbarSearch("processes", "Nombre, comando, usuario, PID…")}
      <span class="grow"></span>
      ${seg("pSort", [["cpu", "Más CPU"], ["rss", "Más memoria"]], state.sort.processes.k === "rss" ? "rss" : "cpu")}
    </div>
    <div class="card table-wrap"><table class="tbl"><thead><tr>
      ${th("processes", "pid", "PID", "num")}${th("processes", "name", "Proceso")}${th("processes", "user", "Usuario", "hide-sm")}${th("processes", "cpu", "CPU", "num")}${th("processes", "rss", "Memoria", "num")}${th("processes", "started", "Activo", "num hide-sm")}<th class="chev"></th>
    </tr></thead><tbody id="p-body"></tbody></table><div class="tbl-foot" id="p-foot"></div></div>`,

  network: () => `
    <div class="page-head"><div><h1>Red</h1><p id="n-sum"></p></div></div>
    <div class="grid-2">
      <div class="card"><div class="card-title">Direcciones <span class="count">clic para copiar</span></div><div class="facts" id="n-ips"></div></div>
      <div class="card"><div class="card-title">Tráfico ahora</div><div id="n-traffic"></div></div>
    </div>
    <div class="sec-title"><h2>Interfaces</h2>${seg("ifVirtual", [["0", "Físicas"], ["1", "Todas"]], state.showVirtual ? "1" : "0")}</div>
    <div class="card table-wrap"><table class="tbl"><thead><tr><th>Interfaz</th><th>Direcciones</th><th class="num">↓ Rx</th><th class="num">↑ Tx</th><th class="num hide-sm">Total ↓ / ↑</th><th class="num hide-sm">Velocidad</th><th class="chev"></th></tr></thead><tbody id="n-ifaces"></tbody></table></div>`,

  ports: () => `
    <div class="page-head"><div><h1>Puertos en escucha</h1><p>Qué está escuchando en este nodo, en qué dirección y qué proceso o contenedor lo abre.</p></div></div>
    <div class="toolbar">
      ${toolbarSearch("ports", "Puerto, proceso, contenedor…")}
      <span id="portScopeWrap"></span>
    </div>
    <div class="card table-wrap"><table class="tbl"><thead><tr>
      ${th("ports", "port", "Puerto", "num")}${th("ports", "proto", "Proto")}${th("ports", "scope", "Expuesto en")}<th>Proceso / contenedor</th><th class="chev"></th>
    </tr></thead><tbody id="ports-body"></tbody></table></div>`,

  tailscale: () => `
    <div class="page-head"><div><h1>Tailscale</h1><p id="ts-sum"></p></div></div>
    <div class="card" style="margin-bottom:14px"><div class="card-title">Este nodo</div><div id="ts-self"></div></div>
    <div class="toolbar">
      ${toolbarSearch("tailscale", "Nombre, IP, sistema…")}
      <span id="tsOnlineWrap"></span>
    </div>
    <div class="card table-wrap"><table class="tbl"><thead><tr>
      ${th("tailscale", "name", "Equipo")}${th("tailscale", "os", "Sistema", "hide-sm")}<th>IP</th>${th("tailscale", "online", "Estado")}${th("tailscale", "rx", "Tráfico", "num hide-sm")}<th class="chev"></th>
    </tr></thead><tbody id="ts-body"></tbody></table></div>`,

  storage: () => `
    <div class="page-head"><div><h1>Almacenamiento</h1><p id="s-sum"></p></div></div>
    <div class="grid-2">
      <div class="card"><div class="card-title">Particiones</div><div id="s-disks"></div></div>
      <div class="stack">
        <div class="card"><div class="card-title">Actividad por disco</div><div id="s-io"></div></div>
        <div class="card"><div class="card-title">Temperatura de discos</div><div id="s-temp"></div></div>
      </div>
    </div>`,

  hardware: () => `
    <div class="page-head"><div><h1>Hardware</h1><p id="h-sum"></p></div></div>
    <div class="gauge-row" id="h-gauges" style="margin-bottom:14px"></div>
    <div class="card" style="margin-bottom:14px"><div class="card-title">Uso por núcleo <span class="count" id="h-freq"></span></div><div id="h-cores" class="cores"></div></div>
    <div class="grid-2">
      <div class="card"><div class="card-title">Sensores de temperatura</div><div id="h-sensors"></div></div>
      <div class="card"><div class="card-title">GPU</div><div id="h-gpus"></div></div>
    </div>`,
};

// ---------------------------------------------------------------- fills
function containerDot(i) {
  if (i.state === "running") return i.health === "unhealthy" ? "crit" : i.health === "starting" ? "warn" : "ok";
  if (i.state === "restarting" || i.state === "dead") return "crit";
  if (i.state === "exited" && !/Exited \(0\)/.test(i.status || "")) return "warn";
  return "idle";
}
// "con problemas": todo lo que genera alerta (no cuenta los que solo están arrancando)
const cProblem = (i) => containerDot(i) === "crit" || (containerDot(i) === "warn" && i.state !== "running");
const cWorst = (items) => (items.some((i) => containerDot(i) === "crit") ? "crit" : items.some(cProblem) ? "warn" : "");

function rootDisk(s) { return s.disks.find((d) => d.mount === "/") || s.disks[0]; }

function quickFacts(s) {
  const n = s.network, ts = n.tailscale;
  const lan = n.interfaces.filter((i) => !i.virtual && i.up && !i.name.startsWith("tailscale"));
  const rows = [];
  lan.forEach((i) => i.ips.filter((x) => x.includes(".")).forEach((ip) => rows.push([`IP LAN (${i.name})`, ip.split("/")[0], ip])));
  if (ts?.ips) ts.ips.forEach((ip) => rows.push([ip.includes(":") ? "Tailscale IPv6" : "Tailscale IPv4", ip]));
  if (ts?.dns) rows.push(["MagicDNS", ts.dns]);
  if (n.public_ip) rows.push(["IP pública", n.public_ip]);
  return rows;
}

const FILLS = {
  overview(s) {
    const sy = s.system;
    $("#o-host").textContent = sy.hostname;
    $("#o-meta").innerHTML = [
      ["", esc(sy.os)], ["kernel", esc(sy.kernel)],
      ["", esc(sy.cpu_model.replace(/\(R\)|\(TM\)|CPU /g, "").replace(/\s+/g, " "))],
      ["encendido", fmtDur(sy.uptime)], ["carga", sy.load.map((x) => x.toFixed(2)).join(" · ")],
    ].map(([k, v]) => `<span>${k ? k + " " : ""}<b>${v}</b></span>`).join("");

    const al = s.alerts || [];
    const worst = al.some((a) => a.level === "crit") ? "crit" : al.length ? "warn" : "";
    $("#o-banner").innerHTML = `<div class="banner ${worst}">
      <div class="ico">${icon(worst ? "warn" : "check")}</div>
      <div class="txt"><b>${worst ? `${al.length} cosa${al.length > 1 ? "s" : ""} necesita${al.length > 1 ? "n" : ""} atención` : "Todo en orden"}</b>
        <span>${worst ? "Haz clic en una alerta para ir directo al dato." : `CPU ${fmtPct(s.cpu.percent)} · RAM ${fmtPct(s.memory.percent)} · ${s.containers.running ?? 0} contenedores activos · actualizado ${fmtTime(s.time)}`}</span></div>
      ${al.length ? `<div class="chips">${al.slice(0, 4).map(alertChip).join("")}${al.length > 4 ? `<a class="chip" href="${href("alerts")}">+${al.length - 4}</a>` : ""}</div>` : ""}
    </div>`;

    const m = s.memory, root = rootDisk(s), g = s.gpus[0], c = s.containers;
    const k = (sec, label, ic, val, unit, sub, level = "", spark = "") =>
      `<a class="kpi ${level}" ${sees(sec) ? `href="${href(sec)}"` : ""}><div class="lbl"><span>${label}</span>${icon(ic)}</div><div class="val">${val}<small>${unit}</small></div><div class="sub">${sub}</div>${spark ? `<canvas class="spark" data-spark="${spark}"></canvas>` : ""}</a>`;
    const rx = fmtBytes(s.network.rx).split(" ");
    $("#o-kpis").innerHTML = [
      k("hardware", "CPU", "hardware", s.cpu.percent.toFixed(0), "%", `${sy.cpu_threads} hilos${s.cpu.freq ? " · " + (s.cpu.freq / 1000).toFixed(2) + " GHz" : ""}`, lvl(s.cpu.percent, 75, 90), "cpu"),
      k("processes", "Memoria", "memory", m.percent.toFixed(0), "%", `${fmtBytes(m.used)} / ${fmtBytes(m.total)}`, lvl(m.percent, 80, 90), "mem"),
      m.swap_total ? k("processes", "Swap", "memory", m.swap_percent.toFixed(0), "%", `${fmtBytes(m.swap_used)} / ${fmtBytes(m.swap_total)}`, lvl(m.swap_percent, 80, 95), "swap") : "",
      root ? k("storage", `Disco ${root.mount}`, "storage", root.percent.toFixed(0), "%", `${fmtBytes(root.free)} libres`, lvl(root.percent, 80, 90)) : "",
      s.cpu_temp != null ? k("hardware", "Temp CPU", "temp", Math.round(s.cpu_temp), "°C", hottestSensor(s), lvl(s.cpu_temp, 75, 85), "cpu_temp") : "",
      g ? k("hardware", "GPU", "gpu", (g.util ?? 0).toFixed(0), "%", `${fmtTemp(g.temp)} · ${fmtBytes((g.mem_used || 0) * 1048576)} VRAM`, lvl(g.temp, 80, 88), "gpu") : "",
      k("network", "Red", "network", rx[0], (rx[1] || "") + "/s ↓", `↑ ${fmtRate(s.network.tx)}`, "", "net_rx"),
      k("containers", "Contenedores", "containers", c.available ? c.running : "—", c.available ? ` / ${c.total}` : "", c.available ? `Docker ${c.version || ""}` : "Docker no disponible",
        cWorst(c.items)),
    ].join("");
    $$("[data-spark]").forEach((cv) => sparkline(cv, state.hist.slice(-120).map((p) => p[cv.dataset.spark]), SPARK_COLORS[cv.dataset.spark], ["cpu", "mem", "swap", "gpu"].includes(cv.dataset.spark) ? 100 : null));

    const facts = [
      ...quickFacts(s).map(([l, v]) => [l, copy(v)]),
      ["Tailscale", s.network.tailscale ? `<span class="state"><span class="dot ${s.network.tailscale.state === "Running" ? "ok" : "warn"}"></span>${esc(s.network.tailscale.state)}</span>` : dash],
      ["Hostname", copy(sy.hostname)],
      ["Docker", esc(c.version || "—") + (c.images != null ? ` <span class="dim">· ${c.images} imágenes</span>` : "")],
      ["Procesos", `${s.processes.count} <span class="dim">· ${s.processes.threads} hilos</span>`],
      ["Arrancó", esc(fmtDate(sy.boot_time))],
    ];
    $("#o-facts").innerHTML = facts.map(([l, v]) => `<div class="fact"><span>${esc(l)}</span><span>${v}</span></div>`).join("");

    const topC = (c.items || []).filter((i) => i.state === "running").sort((a, b) => (b.cpu || 0) - (a.cpu || 0) || (b.mem || 0) - (a.mem || 0)).slice(0, 5);
    if ($("#o-cont")) $("#o-cont").innerHTML = `<tbody>${topC.map((i) => `<tr data-open="container:${esc(i.name)}">
      <td><span class="state"><span class="dot ${containerDot(i)}"></span><span class="name">${esc(i.name)}</span></span></td>
      <td class="num"><div class="mini">${fmtPct(i.cpu, 1)}${bar(i.cpu, 50, 80)}</div></td>
      <td class="num">${fmtBytes(i.mem)}</td><td class="chev">${icon("chev").replace("<svg", '<svg width="14" height="14"')}</td></tr>`).join("") || `<tr><td class="empty">Sin contenedores activos</td></tr>`}</tbody>`;

    const topP = [...s.processes.top].sort((a, b) => b.cpu - a.cpu).slice(0, 5);
    if ($("#o-proc")) $("#o-proc").innerHTML = `<tbody>${topP.map((i) => `<tr data-open="process:${i.pid}">
      <td><span class="name">${esc(i.name)}</span> <span class="dim mono" style="font-size:11.5px">${i.pid}</span></td>
      <td class="num"><div class="mini">${fmtPct(i.cpu, 1)}${bar(i.cpu, 50, 80)}</div></td>
      <td class="num">${fmtBytes(i.rss)}</td><td class="chev">${icon("chev").replace("<svg", '<svg width="14" height="14"')}</td></tr>`).join("")}</tbody>`;
  },

  alerts(s) {
    const al = s.alerts || [];
    $("#a-now").innerHTML = al.length
      ? al.map((a) => `<div class="alert-item ${a.level}"><span class="lvl">${a.level === "crit" ? "Crítico" : "Aviso"}</span><span class="msg">${esc(a.msg)}</span>${a.section ? `<a class="link" href="${href(a.section, a.ref)}">Ver ${secById(a.section)?.label.toLowerCase() || ""} →</a>` : ""}</div>`).join("")
      : `<div class="card big-empty">${icon("check")}<b>Sin alertas</b>Todas las métricas están dentro de los umbrales.</div>`;
    const kinds = { new: ["Apareció", "warn"], resolved: ["Se resolvió", "ok"], active: ["Activa al abrir", ""] };
    $("#a-log").innerHTML = `<thead><tr><th>Hora</th><th>Evento</th><th>Alerta</th><th></th></tr></thead><tbody>${
      state.alertLog.map((e) => `<tr><td class="mono dim">${fmtTime(e.t)}</td><td><span class="tag ${kinds[e.kind][1]}">${kinds[e.kind][0]}</span></td>
        <td><span class="state"><span class="dot ${e.kind === "resolved" ? "idle" : e.level}"></span>${esc(e.msg)}</span></td>
        <td class="num">${e.section ? `<a class="link" href="${href(e.section, e.ref)}">Ver →</a>` : ""}</td></tr>`).join("")
      || `<tr><td colspan="4" class="empty">Sin cambios desde que abriste la página.</td></tr>`}</tbody>`;
  },

  history() { drawCharts(); },

  containers(s) {
    const c = s.containers;
    if (!c.available) { $("#c-sum").textContent = "Docker no disponible en este nodo"; $("#c-body").innerHTML = `<tr><td colspan="7" class="empty">Docker no disponible</td></tr>`; return; }
    const all = c.items;
    const counts = { all: all.length, running: all.filter((i) => i.state === "running").length, stopped: all.filter((i) => i.state !== "running").length, problem: all.filter(cProblem).length };
    $("#c-sum").textContent = `${counts.running} activos de ${counts.all} · ${c.images ?? "?"} imágenes · Docker ${c.version || ""}`;
    $("#cStateWrap").innerHTML = seg("cState", [["all", `Todos<span class="n">${counts.all}</span>`], ["running", `Activos<span class="n">${counts.running}</span>`], ["stopped", `Parados<span class="n">${counts.stopped}</span>`], ["problem", `Con problemas<span class="n">${counts.problem}</span>`]], state.cState);
    $("#cState").onclick = (e) => { const b = e.target.closest("button"); if (b) { state.cState = b.dataset.v; update(); } };

    let items = all;
    if (state.cState === "running") items = items.filter((i) => i.state === "running");
    if (state.cState === "stopped") items = items.filter((i) => i.state !== "running");
    if (state.cState === "problem") items = items.filter(cProblem);
    const q = state.f.containers;
    items = items.filter((i) => match(q, i.name, i.image, i.project || "", i.ports.join(" "), i.status));
    items = sortItems("containers", items, { state: (i) => (i.state === "running" ? 0 : 1) + (cProblem(i) ? -1 : 0) });
    const memTotal = s.memory.total;
    const row = (i) => {
      const memPct = i.mem != null ? (i.mem / (i.mem_limit || memTotal)) * 100 : null;
      return `<tr data-open="container:${esc(i.name)}">
        <td><div class="name">${esc(i.name)}</div>${i.project && !state.cGroup ? `<div class="sub">${esc(i.project)}</div>` : ""}</td>
        <td><span class="state"><span class="dot ${containerDot(i)}"></span>${esc(i.status)}</span></td>
        <td class="hide-sm dim trunc mono" style="font-size:12px;max-width:240px" title="${esc(i.image)}">${esc(i.image)}</td>
        <td class="hide-sm">${i.ports.slice(0, 3).map((p) => `<span class="tag">${esc(p)}</span>`).join("")}${i.ports.length > 3 ? `<span class="tag">+${i.ports.length - 3}</span>` : ""}${i.ports.length ? "" : dash}</td>
        <td class="num">${i.cpu != null ? `<div class="mini">${fmtPct(i.cpu, 1)}${bar(i.cpu, 50, 80)}</div>` : dash}</td>
        <td class="num">${i.mem != null ? `<div class="mini">${fmtBytes(i.mem)}${bar(memPct, 70, 90)}</div>` : dash}</td>
        <td class="chev">${icon("chev").replace("<svg", '<svg width="14" height="14"')}</td></tr>`;
    };
    let html = "";
    if (state.cGroup) {
      const groups = {};
      items.forEach((i) => (groups[i.project || "—"] ||= []).push(i));
      Object.keys(groups).sort((a, b) => (a === "—") - (b === "—") || a.localeCompare(b)).forEach((g) => {
        const gi = groups[g];
        const cpu = gi.reduce((a, i) => a + (i.cpu || 0), 0), mem = gi.reduce((a, i) => a + (i.mem || 0), 0);
        html += `<tr><td colspan="4" style="background:var(--card-2)"><b>${g === "—" ? "Sin proyecto" : esc(g)}</b> <span class="dim">· ${gi.filter((i) => i.state === "running").length}/${gi.length} activos</span></td>
          <td class="num dim" style="background:var(--card-2)">${fmtPct(cpu, 1)}</td><td class="num dim" style="background:var(--card-2)">${fmtBytes(mem)}</td><td style="background:var(--card-2)"></td></tr>` + gi.map(row).join("");
      });
    } else html = items.map(row).join("");
    $("#c-body").innerHTML = html || `<tr><td colspan="7" class="empty">Sin resultados${q ? ` para “${esc(q)}”` : ""}</td></tr>`;
  },

  processes(s) {
    const p = s.processes;
    $("#p-sum").textContent = `${p.count} procesos · ${p.threads} hilos · CPU ${fmtPct(s.cpu.percent)} · RAM ${fmtPct(s.memory.percent)}`;
    const q = state.f.processes;
    let items = p.top.filter((i) => match(q, i.name, i.cmd, i.user, String(i.pid)));
    items = sortItems("processes", items, { started: (i) => (i.started ? s.time - i.started : null) });
    $("#p-body").innerHTML = items.map((i) => `<tr data-open="process:${i.pid}">
      <td class="num dim">${i.pid}</td>
      <td><div class="name">${esc(i.name)}</div><div class="sub trunc mono" title="${esc(i.cmd)}">${esc(i.cmd)}</div></td>
      <td class="hide-sm muted">${esc(i.user)}</td>
      <td class="num"><div class="mini">${fmtPct(i.cpu, 1)}${bar(i.cpu, 50, 80)}</div></td>
      <td class="num"><div class="mini">${fmtBytes(i.rss)}${bar(i.mem, 30, 60)}</div></td>
      <td class="num hide-sm dim">${i.started ? fmtDur(s.time - i.started) : "—"}</td>
      <td class="chev">${icon("chev").replace("<svg", '<svg width="14" height="14"')}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">Sin resultados</td></tr>`;
    $("#p-foot").textContent = `Se muestran los ${p.top.length} procesos que más CPU o memoria usan (de ${p.count}). La CPU es relativa al total de la máquina.`;
  },

  network(s) {
    const n = s.network;
    $("#n-sum").textContent = `${n.interfaces.filter((i) => i.up && !i.virtual).length} interfaces activas · ↓ ${fmtRate(n.rx)} · ↑ ${fmtRate(n.tx)}`;
    const lan = n.interfaces.filter((i) => !i.virtual && i.up && !i.name.startsWith("tailscale"));
    const rows = [...quickFacts(s).map(([l, v]) => [l, copy(v)]), ...lan.filter((i) => i.mac).map((i) => [`MAC ${i.name}`, copy(i.mac)])];
    $("#n-ips").innerHTML = rows.map(([l, v]) => `<div class="fact"><span>${esc(l)}</span><span>${v}</span></div>`).join("") || `<div class="empty">Sin datos</div>`;
    const max = Math.max(...n.interfaces.filter((i) => !i.virtual).map((i) => Math.max(i.rx, i.tx)), 1);
    $("#n-traffic").innerHTML = n.interfaces.filter((i) => !i.virtual && i.up).map((i) => `<div class="row"><span class="name">${esc(i.name)}</span>
      <span class="r" style="flex:1;max-width:60%"><div style="display:flex;gap:8px;align-items:center;justify-content:flex-end"><span style="color:var(--c5)">↓ ${fmtRate(i.rx)}</span><span style="color:var(--c6)">↑ ${fmtRate(i.tx)}</span></div>
      <div class="bar" style="margin-top:5px;height:4px"><i style="width:${(Math.max(i.rx, i.tx) / max) * 100}%;background:var(--c5)"></i></div></span></div>`).join("") || `<div class="empty">Sin tráfico</div>`;
    const ifs = n.interfaces.filter((i) => state.showVirtual || !i.virtual);
    $("#n-ifaces").innerHTML = ifs.map((i) => `<tr data-open="iface:${esc(i.name)}">
      <td><span class="state"><span class="dot ${i.up ? "ok" : "off"}"></span><span class="name">${esc(i.name)}</span></span></td>
      <td>${i.ips.map((x) => `<span class="tag">${esc(x)}</span>`).join("") || dash}</td>
      <td class="num">${fmtRate(i.rx)}</td><td class="num">${fmtRate(i.tx)}</td>
      <td class="num hide-sm dim">${fmtBytes(i.rx_total)} / ${fmtBytes(i.tx_total)}</td>
      <td class="num hide-sm dim">${fmtSpeed(i.speed)}</td>
      <td class="chev">${icon("chev").replace("<svg", '<svg width="14" height="14"')}</td></tr>`).join("");
  },

  ports(s) {
    const all = s.network.listening || [];
    const byPort = portOwners(s);
    const counts = { all: all.length, todas: all.filter((p) => p.scope === "todas").length, "específica": all.filter((p) => p.scope === "específica").length, local: all.filter((p) => p.scope === "local").length };
    $("#portScopeWrap").innerHTML = seg("portScope", [["all", `Todos<span class="n">${counts.all}</span>`], ["todas", `Todas las IPs<span class="n">${counts.todas}</span>`], ["específica", `IP específica<span class="n">${counts["específica"]}</span>`], ["local", `Solo local<span class="n">${counts.local}</span>`]], state.portScope);
    $("#portScope").onclick = (e) => { const b = e.target.closest("button"); if (b) { state.portScope = b.dataset.v; update(); } };
    let items = all.filter((p) => state.portScope === "all" || p.scope === state.portScope);
    const q = state.f.ports;
    items = items.filter((p) => match(q, String(p.port), p.proto, p.process || "", byPort[`${p.proto}:${p.port}`] || "", p.addrs.join(" ")));
    items = sortItems("ports", items);
    const scopeCls = { todas: "warn", local: "", "específica": "ok" };
    $("#ports-body").innerHTML = items.map((p) => {
      const ctr = byPort[`${p.proto}:${p.port}`];
      return `<tr data-open="port:${p.proto}:${p.port}">
        <td class="num name">${p.port}</td><td class="muted">${p.proto}</td>
        <td><span class="chip ${scopeCls[p.scope]}" style="padding:1px 8px">${p.scope}</span> <span class="dim mono hide-sm" style="font-size:12px" title="${esc(p.addrs.join(", "))}">${esc(p.addrs.slice(0, 3).join(", "))}${p.addrs.length > 3 ? ` +${p.addrs.length - 3}` : ""}</span></td>
        <td>${ctr ? `<span class="tag c">${esc(ctr)}</span> ` : ""}${p.process ? esc(p.process) + ` <span class="dim">(${p.pid})</span>` : ctr ? "" : dash}</td>
        <td class="chev">${icon("chev").replace("<svg", '<svg width="14" height="14"')}</td></tr>`;
    }).join("") || `<tr><td colspan="5" class="empty">Sin resultados</td></tr>`;
  },

  tailscale(s) {
    const ts = s.network.tailscale;
    if (!ts) { $("#ts-sum").textContent = "Tailscale no disponible en este nodo"; $("#ts-self").innerHTML = `<div class="empty">Sin socket de tailscaled</div>`; $("#ts-body").innerHTML = ""; return; }
    const on = ts.peers.filter((p) => p.online).length;
    $("#ts-sum").textContent = `${on} de ${ts.peers.length} equipos en línea · ${ts.state} · v${(ts.version || "").split("-")[0]}`;
    $("#ts-self").innerHTML = `<dl class="kv"><dt>Nombre</dt><dd>${esc(ts.name)}</dd><dt>MagicDNS</dt><dd>${copy(ts.dns)}</dd>${ts.ips.map((ip) => `<dt>${ip.includes(":") ? "IPv6" : "IPv4"}</dt><dd>${copy(ip)}</dd>`).join("")}<dt>Estado</dt><dd>${esc(ts.state)}</dd></dl>`;
    $("#tsOnlineWrap").innerHTML = seg("tsOnline", [["all", `Todos<span class="n">${ts.peers.length}</span>`], ["on", `En línea<span class="n">${on}</span>`], ["off", `Desconectados<span class="n">${ts.peers.length - on}</span>`]], state.tsOnline);
    $("#tsOnline").onclick = (e) => { const b = e.target.closest("button"); if (b) { state.tsOnline = b.dataset.v; update(); } };
    let items = ts.peers.filter((p) => state.tsOnline === "all" || (state.tsOnline === "on") === p.online);
    items = items.filter((p) => match(state.f.tailscale, p.name, p.dns, p.os, p.ips.join(" ")));
    items = sortItems("tailscale", items, { online: (p) => (p.online ? 1 : 0), rx: (p) => (p.rx || 0) + (p.tx || 0) });
    $("#ts-body").innerHTML = items.map((p) => `<tr data-open="peer:${esc(p.name)}">
      <td><div class="name">${esc(p.name)}${p.exit_node ? ' <span class="tag ok">exit node</span>' : ""}</div><div class="sub mono">${esc(p.dns)}</div></td>
      <td class="hide-sm"><span class="tag">${esc(p.os)}</span></td>
      <td>${copy(p.ips[0])}</td>
      <td><span class="state"><span class="dot ${p.online ? "ok" : "off"}"></span>${p.online ? "En línea" : esc(fmtAgo(p.last_seen))}</span></td>
      <td class="num hide-sm dim">↓${fmtBytes(p.rx)} ↑${fmtBytes(p.tx)}</td>
      <td class="chev">${icon("chev").replace("<svg", '<svg width="14" height="14"')}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">Sin resultados</td></tr>`;
  },

  storage(s) {
    const tot = s.disks.reduce((a, d) => a + d.total, 0), used = s.disks.reduce((a, d) => a + d.used, 0);
    $("#s-sum").textContent = `${s.disks.length} particiones · ${fmtBytes(used)} usados de ${fmtBytes(tot)} · lectura ${fmtRate(s.disk_io.read)} · escritura ${fmtRate(s.disk_io.write)}`;
    $("#s-disks").innerHTML = s.disks.map((d) => `<div class="disk" data-ref="${esc(d.mount)}">
      <div class="top"><span><b style="font-weight:500">${esc(d.mount)}</b> <span class="tag">${esc(d.fs)}</span></span><span class="r">${fmtBytes(d.used)} / ${fmtBytes(d.total)} · <b style="color:var(--text)">${fmtPct(d.percent)}</b></span></div>
      ${bar(d.percent, 80, 90)}
      <div class="dim mono" style="font-size:11.5px;margin-top:6px;display:flex;justify-content:space-between"><span>${esc(d.device)}</span><span>${fmtBytes(d.free)} libres</span></div>
    </div>`).join("") || `<div class="empty">Sin datos</div>`;
    $("#s-io").innerHTML = s.disk_io.devices.map((d) => `<div class="row"><span class="name">${esc(d.name)}</span><span class="r">L ${fmtRate(d.read)} · E ${fmtRate(d.write)}</span></div>`).join("") || `<div class="empty">Sin datos</div>`;
    const dt = s.temps.filter((t) => /nvme|drivetemp/i.test(t.chip));
    $("#s-temp").innerHTML = dt.map((t) => `<div class="row"><span>${esc(t.chip)} <span class="dim">${esc(t.label)}</span></span><span class="r" style="color:${tempColor(t)}">${fmtTemp(t.current)}</span></div>`).join("") || `<div class="empty">Sin sensores de disco</div>`;
  },

  hardware(s) {
    const sy = s.system, g = s.gpus[0];
    $("#h-sum").textContent = `${sy.cpu_model} · ${sy.cpu_cores} núcleos / ${sy.cpu_threads} hilos · ${sy.arch}`;
    const gauge = (label, v, unit, pct, w, c) => `<div class="gauge"><div class="lbl">${label}</div><div class="v">${v}<small>${unit}</small></div>${bar(pct, w, c)}</div>`;
    $("#h-gauges").innerHTML = [
      gauge("Uso CPU", s.cpu.percent.toFixed(0), "%", s.cpu.percent, 75, 90),
      s.cpu_temp != null ? gauge("Temp CPU", Math.round(s.cpu_temp), "°C", s.cpu_temp, 75, 85) : "",
      s.cpu.freq ? gauge("Frecuencia", (s.cpu.freq / 1000).toFixed(2), " GHz", s.cpu.freq_max ? (s.cpu.freq / s.cpu.freq_max) * 100 : 0, 101, 101) : "",
      gauge("Carga 1 min", sy.load[0].toFixed(2), ` / ${sy.cpu_threads}`, (sy.load[0] / sy.cpu_threads) * 100, 75, 100),
      gauge("Memoria", s.memory.percent.toFixed(0), "%", s.memory.percent, 80, 90),
      g ? gauge("GPU", (g.util ?? 0).toFixed(0), "%", g.util, 80, 95) : "",
    ].join("");
    $("#h-freq").textContent = s.cpu.freq ? `${(s.cpu.freq / 1000).toFixed(2)} GHz${s.cpu.freq_max ? ` · máx ${(s.cpu.freq_max / 1000).toFixed(2)}` : ""}` : "";
    $("#h-cores").innerHTML = s.cpu.per_core.map((v, i) => `<div class="core ${lvl(v, 75, 90)}"><div class="fill" style="height:${v}%"></div><div class="top"><span>#${i}</span><b>${fmtPct(v)}</b></div></div>`).join("");
    const chips = {};
    s.temps.forEach((t) => (chips[t.chip] ||= []).push(t));
    $("#h-sensors").innerHTML = Object.entries(chips).map(([chip, ts]) => `<div class="pl-group" style="padding:8px 0 2px">${esc(chip)}</div>` +
      ts.map((t) => `<div class="row"><span>${esc(t.label)}</span><span class="r" style="color:${tempColor(t)}">${fmtTemp(t.current)}${t.high ? ` <span class="dim">/ ${Math.round(t.high)}</span>` : ""}</span></div>`).join("")).join("") || `<div class="empty">Sin sensores</div>`;
    $("#h-gpus").innerHTML = s.gpus.map((g) => `<div style="margin-bottom:12px;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><b style="font-weight:500">${esc(g.name)}</b> <span class="tag">driver ${esc(g.driver)}</span></div>
      <div class="gauge-row" style="grid-template-columns:1fr 1fr;margin-bottom:12px">
        ${gauge("Uso", fmtPct(g.util), "", g.util, 80, 95)}
        ${gauge("Temperatura", fmtTemp(g.temp), "", g.temp, 80, 88)}
        ${gauge("VRAM", fmtBytes(g.mem_used * 1048576), ` / ${fmtBytes(g.mem_total * 1048576)}`, (g.mem_used / g.mem_total) * 100, 80, 95)}
        ${gauge("Consumo", g.power != null ? g.power.toFixed(0) : "—", g.power_limit ? ` / ${g.power_limit.toFixed(0)} W` : " W", g.power_limit ? (g.power / g.power_limit) * 100 : 0, 80, 95)}
      </div>
      <dl class="kv"><dt>Ventilador</dt><dd>${fmtPct(g.fan)}</dd></dl>`).join('<hr style="border:0;border-top:1px solid var(--line);margin:14px 0">') || `<div class="empty">Sin GPU detectada</div>`;
  },
};

function alertChip(a) {
  const inner = `${a.level === "crit" ? "●" : "▲"} ${esc(a.msg)}`;
  return a.section ? `<a class="chip ${a.level}" href="${href(a.section, a.ref)}">${inner}</a>` : `<span class="chip ${a.level}">${inner}</span>`;
}
function hottestSensor(s) {
  const others = s.temps.filter((t) => t.chip !== "coretemp" && t.chip !== "k10temp");
  if (!others.length) return `${s.temps.length} sensores`;
  const hot = others.reduce((a, b) => (b.current > a.current ? b : a));
  return `${hot.chip} ${fmtTemp(hot.current)}`;
}
function tempColor(t) {
  const c = t.crit || t.high || 100;
  return t.current >= c * 0.9 ? css("--crit") : t.current >= c * 0.8 ? css("--warn") : "";
}
const fmtSpeed = (sp) => (sp ? (sp >= 1000 ? sp / 1000 + " Gb/s" : sp + " Mb/s") : "—");
function portOwners(s) {
  const byPort = {};
  (s.containers.items || []).forEach((c) => c.ports.forEach((p) => {
    const m = p.match(/(\d+)→\d+\/(\w+)/);
    if (m) byPort[`${m[2]}:${m[1]}`] = c.name;
  }));
  return byPort;
}

// ---------------------------------------------------------------- drawer
const DRAWERS = {
  container(s, key) {
    const i = s.containers.items.find((x) => x.name === key);
    if (!i) return null;
    const memPct = i.mem != null ? (i.mem / (i.mem_limit || s.memory.total)) * 100 : null;
    const listening = (s.network.listening || []).filter((p) => i.ports.some((cp) => cp.match(/(\d+)→/)?.[1] === String(p.port)));
    return {
      title: `<h3><span class="dot ${containerDot(i)}"></span>${esc(i.name)}</h3><div class="sub">${esc(i.status)}</div>`,
      body: `
        ${i.state === "running" ? `<div class="gauge-row">
          <div class="gauge"><div class="lbl">CPU</div><div class="v">${fmtPct(i.cpu, 1)}</div>${bar(i.cpu, 50, 80)}</div>
          <div class="gauge"><div class="lbl">Memoria</div><div class="v">${fmtBytes(i.mem)}<small>${i.mem_limit ? " / " + fmtBytes(i.mem_limit) : ""}</small></div>${bar(memPct, 70, 90)}</div>
        </div>
        <div class="card" style="padding:12px 12px 0"><div class="card-title" style="margin-bottom:4px">CPU en esta sesión <span class="legend"><span><i style="background:var(--c1)"></i>CPU</span></span></div><canvas id="d-spark" style="width:100%;height:70px;display:block"></canvas></div>` : ""}
        <div class="card"><dl class="kv">
          <dt>Estado</dt><dd>${esc(i.state)}${i.health ? ` · ${esc(i.health)}` : ""}</dd>
          <dt>Imagen</dt><dd>${copy(i.image)}</dd>
          <dt>ID</dt><dd>${copy(i.id)}</dd>
          <dt>Proyecto</dt><dd>${i.project ? esc(i.project) : "—"}</dd>
          <dt>Creado</dt><dd>${i.created ? esc(fmtDate(i.created)) : "—"}</dd>
        </dl></div>
        <div class="card"><div class="card-title">Puertos publicados</div>${i.ports.map((p) => {
          const [, pub, proto] = p.match(/(\d+)→\d+\/(\w+)/) || [];
          const l = listening.find((x) => String(x.port) === pub && x.proto === proto);
          return `<div class="row"><span>${copy(p)}</span>${l ? `<a class="chip" style="padding:1px 8px" href="${href("ports", `${l.proto}:${l.port}`)}">${esc(l.scope)}</a>` : ""}</div>`;
        }).join("") || `<div class="dim">Ninguno</div>`}</div>
        <div class="card"><div class="card-title">Comandos útiles</div>
          <div class="row"><span>Logs</span>${copy(`docker logs -f --tail 200 ${i.name}`)}</div>
          <div class="row"><span>Shell</span>${copy(`docker exec -it ${i.name} sh`)}</div>
          <div class="row"><span>Reiniciar</span>${copy(`docker restart ${i.name}`)}</div>
        </div>`,
      after() {
        const cv = $("#d-spark");
        if (cv) sparkline(cv, (state.cHist[i.name] || []).map((p) => p.cpu), "--c1", null, true);
      },
    };
  },
  process(s, key) {
    const i = s.processes.top.find((x) => String(x.pid) === String(key));
    if (!i) return null;
    const ports = (s.network.listening || []).filter((p) => p.pid === i.pid);
    return {
      title: `<h3>${esc(i.name)}</h3><div class="sub">PID ${i.pid} · ${esc(i.user)}</div>`,
      body: `
        <div class="gauge-row">
          <div class="gauge"><div class="lbl">CPU</div><div class="v">${fmtPct(i.cpu, 1)}</div>${bar(i.cpu, 50, 80)}</div>
          <div class="gauge"><div class="lbl">Memoria</div><div class="v">${fmtBytes(i.rss)}<small> · ${fmtPct(i.mem, 1)}</small></div>${bar(i.mem, 30, 60)}</div>
        </div>
        <div class="card"><div class="card-title">Comando <span class="link copy-btn" data-copy="${esc(i.cmd)}">Copiar</span></div><div class="cmd">${esc(i.cmd)}</div></div>
        <div class="card"><dl class="kv">
          <dt>PID</dt><dd>${copy(String(i.pid))}</dd><dt>Usuario</dt><dd>${esc(i.user)}</dd><dt>Estado</dt><dd>${esc(i.status)}</dd>
          <dt>Inició</dt><dd>${i.started ? esc(fmtDate(i.started)) : "—"}</dd><dt>Activo</dt><dd>${i.started ? fmtDur(s.time - i.started) : "—"}</dd>
        </dl></div>
        ${ports.length ? `<div class="card"><div class="card-title">Puertos que abre</div>${ports.map((p) => `<a class="row click" href="${href("ports", `${p.proto}:${p.port}`)}"><span>${p.port}/${p.proto}</span><span class="r">${esc(p.scope)}</span></a>`).join("")}</div>` : ""}
        <div class="card"><div class="card-title">Comandos útiles</div>
          <div class="row"><span>Detalle</span>${copy(`ps -o pid,ppid,user,%cpu,%mem,etime,cmd -p ${i.pid}`, "ps -p …")}</div>
          <div class="row"><span>Terminar</span>${copy(`kill ${i.pid}`, `kill ${i.pid}`)}</div>
        </div>`,
    };
  },
  port(s, key) {
    const [proto, port] = key.split(":");
    const p = (s.network.listening || []).find((x) => x.proto === proto && String(x.port) === port);
    if (!p) return null;
    const ctr = portOwners(s)[key];
    const proc = p.pid && s.processes.top.find((x) => x.pid === p.pid);
    const ts = s.network.tailscale;
    const host = ts?.dns || s.system.hostname;
    const exposed = { todas: "Escucha en todas las interfaces: accesible desde la LAN, Tailscale y (si el router lo reenvía) internet.", local: "Solo accesible desde esta misma máquina.", "específica": "Escucha solo en las direcciones indicadas." }[p.scope];
    return {
      title: `<h3>${p.port}<span class="dim" style="font-weight:400">/${p.proto}</span></h3><div class="sub">${esc(ctr || p.process || "proceso desconocido")}</div>`,
      body: `
        <div class="card"><div class="card-title">Exposición</div><p style="margin:0 0 10px;color:var(--muted);font-size:13px">${exposed}</p>${p.addrs.map((a) => `<span class="tag">${esc(a)}</span>`).join("")}</div>
        <div class="card"><dl class="kv">
          <dt>Proceso</dt><dd>${p.process ? `${proc ? `<a class="link" href="${href("processes", p.pid)}">${esc(p.process)}</a>` : esc(p.process)} (${p.pid})` : "—"}</dd>
          <dt>Contenedor</dt><dd>${ctr ? `<a class="link" href="${href("containers", ctr)}">${esc(ctr)}</a>` : "—"}</dd>
        </dl></div>
        ${p.proto === "tcp" && p.scope !== "local" ? `<div class="card"><div class="card-title">Abrir</div>
          <div class="row"><span>Tailscale</span>${copy(`http://${host}:${p.port}`)}</div>
          ${ts?.ips?.[0] ? `<div class="row"><span>IP Tailscale</span>${copy(`http://${ts.ips[0]}:${p.port}`)}</div>` : ""}</div>` : ""}`,
    };
  },
  peer(s, key) {
    const p = s.network.tailscale?.peers.find((x) => x.name === key);
    if (!p) return null;
    return {
      title: `<h3><span class="dot ${p.online ? "ok" : "off"}"></span>${esc(p.name)}</h3><div class="sub">${esc(p.os)} · ${p.online ? "en línea" : "visto " + esc(fmtAgo(p.last_seen))}</div>`,
      body: `<div class="card"><dl class="kv">
        <dt>MagicDNS</dt><dd>${copy(p.dns)}</dd>
        ${p.ips.map((ip) => `<dt>${ip.includes(":") ? "IPv6" : "IPv4"}</dt><dd>${copy(ip)}</dd>`).join("")}
        <dt>Recibido</dt><dd>${fmtBytes(p.rx)}</dd><dt>Enviado</dt><dd>${fmtBytes(p.tx)}</dd>
        <dt>Exit node</dt><dd>${p.exit_node ? "sí" : "no"}</dd>
        <dt>Última vez</dt><dd>${p.last_seen ? esc(new Date(p.last_seen).toLocaleString()) : "—"}</dd>
      </dl></div>
      <div class="card"><div class="card-title">Comandos útiles</div>
        <div class="row"><span>Ping</span>${copy(`tailscale ping ${p.name}`)}</div>
        <div class="row"><span>SSH</span>${copy(`ssh ${p.dns}`)}</div></div>`,
    };
  },
  iface(s, key) {
    const i = s.network.interfaces.find((x) => x.name === key);
    if (!i) return null;
    return {
      title: `<h3><span class="dot ${i.up ? "ok" : "off"}"></span>${esc(i.name)}</h3><div class="sub">${i.virtual ? "virtual" : "física"} · ${fmtSpeed(i.speed)} · MTU ${i.mtu}</div>`,
      body: `<div class="gauge-row">
        <div class="gauge"><div class="lbl">↓ Recibiendo</div><div class="v" style="color:var(--c5)">${fmtRate(i.rx)}</div></div>
        <div class="gauge"><div class="lbl">↑ Enviando</div><div class="v" style="color:var(--c6)">${fmtRate(i.tx)}</div></div></div>
        <div class="card"><dl class="kv">
          ${i.ips.map((ip) => `<dt>${ip.includes(":") ? "IPv6" : "IPv4"}</dt><dd>${copy(ip)}</dd>`).join("")}
          <dt>MAC</dt><dd>${copy(i.mac)}</dd>
          <dt>Total recibido</dt><dd>${fmtBytes(i.rx_total)}</dd><dt>Total enviado</dt><dd>${fmtBytes(i.tx_total)}</dd>
        </dl></div>`,
    };
  },
};

function openDrawer(type, key) {
  state.drawer = { type, key };
  renderDrawer();
  $("#drawer").classList.add("open");
  $("#drawer").setAttribute("aria-hidden", "false");
}
function closeDrawer() {
  state.drawer = null;
  $("#drawer").classList.remove("open");
  $("#drawer").setAttribute("aria-hidden", "true");
}
function renderDrawer() {
  const d = state.drawer;
  if (!d || !state.snap) return;
  const r = DRAWERS[d.type]?.(state.snap, d.key);
  if (!r) {
    $("#drawerTitle").innerHTML = `<h3>${esc(d.key)}</h3>`;
    $("#drawerBody").innerHTML = `<div class="empty">Ya no aparece en los datos de este nodo.</div>`;
    return;
  }
  $("#drawerTitle").innerHTML = r.title;
  // "frozen": la pestaña actual (p. ej. logs) se gestiona sola; no la pisamos con cada snapshot
  const k = `${d.type}:${d.key}:${d.tab || ""}`;
  if (d.frozen && $("#drawerBody").dataset.k === k) return;
  $("#drawerBody").dataset.k = k;
  $("#drawerBody").innerHTML = r.body;
  r.after?.();
}

// --------------------------------------------------------------- palette
function paletteItems() {
  const s = state.snap, items = [];
  const nid = state.nodeId || state.nodes[0]?.id || "local";
  const h = (sec, ref) => `#/n/${enc(nid)}/${sec}${ref != null ? "/" + enc(ref) : ""}`;
  SECTIONS.filter((x) => sees(x.id)).forEach((x) => items.push({ g: "Secciones", icon: x.icon, label: x.label, hint: x.key, go: h(x.id) }));
  if (state.nodes.length > 1) {
    items.push({ g: "Nodos", icon: "overview", label: "Vista general", go: "#/" });
    state.nodes.forEach((n) => items.push({ g: "Nodos", icon: "server", label: n.name, sub: n.summary?.ts_ip, go: `#/n/${enc(n.id)}/overview` }));
  }
  if (!s) return items;
  (s.alerts || []).forEach((a) => items.push({ g: "Alertas", icon: "warn", label: a.msg, hint: a.level, go: a.section ? h(a.section, a.ref) : h("alerts") }));
  quickFacts(s).forEach(([l, v]) => items.push({ g: "Direcciones", icon: "pin", label: v, sub: l, hint: "copiar", copy: v }));
  s.containers.items.forEach((c) => items.push({ g: "Contenedores", icon: "containers", label: c.name, sub: `${c.image} ${c.project || ""} ${c.ports.join(" ")}`, hint: c.state === "running" ? fmtPct(c.cpu, 1) : c.state, go: h("containers", c.name) }));
  const owners = portOwners(s);
  (s.network.listening || []).forEach((p) => items.push({ g: "Puertos", icon: "ports", label: `${p.port}/${p.proto}`, sub: `${owners[`${p.proto}:${p.port}`] || p.process || ""} ${p.scope}`, alias: `:${p.port} puerto ${p.port}`, go: h("ports", `${p.proto}:${p.port}`) }));
  s.processes.top.forEach((p) => items.push({ g: "Procesos", icon: "processes", label: p.name, sub: `pid ${p.pid} ${p.user}`, alias: p.cmd, hint: fmtPct(p.cpu, 1), go: h("processes", p.pid) }));
  (s.network.tailscale?.peers || []).forEach((p) => items.push({ g: "Tailscale", icon: "tailscale", label: p.name, sub: `${p.ips[0] || ""} ${p.os}`, alias: p.dns, hint: p.online ? "en línea" : "offline", go: h("tailscale", p.name) }));
  s.network.interfaces.forEach((i) => items.push({ g: "Interfaces", icon: "network", label: i.name, sub: i.ips.join(" "), go: h("network", i.name) }));
  s.disks.forEach((d) => items.push({ g: "Discos", icon: "storage", label: d.mount, sub: `${d.device} ${fmtPct(d.percent)}`, go: h("storage") }));
  return items;
}

const pal = { items: [], shown: [], idx: 0 };
function openPalette() {
  pal.items = paletteItems();
  $("#palette").hidden = false;
  const inp = $("#paletteInput");
  inp.value = "";
  filterPalette();
  inp.focus();
}
function closePalette() { $("#palette").hidden = true; }
function filterPalette() {
  const q = $("#paletteInput").value.trim().toLowerCase();
  let list;
  if (!q) list = pal.items.filter((x) => x.g === "Secciones" || x.g === "Gestión" || x.g === "Alertas" || x.g === "Nodos" || x.g === "Direcciones");
  else {
    const toks = q.split(/\s+/);
    list = pal.items.map((x) => {
      const hay = `${x.label} ${x.sub || ""} ${x.alias || ""} ${x.g}`.toLowerCase();
      if (!toks.every((t) => hay.includes(t))) return null;
      const l = x.label.toLowerCase();
      const score = l === q ? 0 : l.startsWith(toks[0]) ? 1 : l.includes(toks[0]) ? 2 : 3;
      return { ...x, score };
    }).filter(Boolean).sort((a, b) => a.score - b.score);
    // máximo 8 por grupo para no ahogar resultados
    const per = {};
    list = list.filter((x) => (per[x.g] = (per[x.g] || 0) + 1) <= 8).slice(0, 60);
  }
  const order = [];
  list.forEach((x) => !order.includes(x.g) && order.push(x.g));
  pal.shown = order.flatMap((g) => list.filter((x) => x.g === g));
  pal.idx = 0;
  const tok = q.split(/\s+/)[0];
  const hl = (t) => {
    if (!tok) return esc(t);
    const i = t.toLowerCase().indexOf(tok);
    return i < 0 ? esc(t) : esc(t.slice(0, i)) + `<mark>${esc(t.slice(i, i + tok.length))}</mark>` + esc(t.slice(i + tok.length));
  };
  let n = 0;
  $("#paletteList").innerHTML = order.map((g) => `<div class="pl-group">${esc(g)}</div>` + pal.shown.filter((x) => x.g === g).map((x) => {
    const i = n++;
    return `<div class="pl-item ${i === 0 ? "on" : ""}" data-i="${i}">${icon(x.icon)}<span class="t">${hl(x.label)}${x.sub ? `<small>${esc(x.sub.trim().slice(0, 70))}</small>` : ""}</span>${x.hint ? `<span class="h">${esc(x.hint)}</span>` : ""}</div>`;
  }).join("")).join("") || `<div class="empty">Nada coincide con “${esc(q)}”</div>`;
}
function movePalette(d) {
  if (!pal.shown.length) return;
  pal.idx = (pal.idx + d + pal.shown.length) % pal.shown.length;
  $$(".pl-item").forEach((el) => el.classList.toggle("on", +el.dataset.i === pal.idx));
  $(`.pl-item[data-i="${pal.idx}"]`)?.scrollIntoView({ block: "nearest" });
}
function choosePalette(i = pal.idx) {
  const x = pal.shown[i];
  if (!x) return;
  closePalette();
  if (x.copy) { copyText(x.copy); return; }
  if (location.hash === x.go) route(); else location.hash = x.go;
}
$("#paletteInput").addEventListener("input", filterPalette);
$("#paletteInput").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { e.preventDefault(); movePalette(1); }
  else if (e.key === "ArrowUp") { e.preventDefault(); movePalette(-1); }
  else if (e.key === "Enter") { e.preventDefault(); choosePalette(); }
  else if (e.key === "Escape") closePalette();
});
$("#paletteList").addEventListener("click", (e) => { const it = e.target.closest(".pl-item"); if (it) choosePalette(+it.dataset.i); });
$("#palette").addEventListener("mousedown", (e) => { if (e.target.id === "palette") closePalette(); });
$("#searchBtn").onclick = openPalette;

// --------------------------------------------------------------- eventos
document.addEventListener("click", (e) => {
  const c = e.target.closest("[data-copy]");
  if (c) { e.preventDefault(); e.stopPropagation(); copyText(c.dataset.copy); return; }
  const row = e.target.closest("[data-open]");
  if (row && !e.target.closest("a")) {
    const [type, ...rest] = row.dataset.open.split(":");
    openDrawer(type, rest.join(":"));
  }
});
$("#drawerClose").onclick = closeDrawer;
$("#menuToggle").onclick = () => document.body.classList.toggle("nav-open");
$("#menu").addEventListener("click", (e) => {
  const t = e.target.closest("[data-side-group]");
  if (!t) return;
  const g = t.dataset.sideGroup;
  // Alt+clic: deja abierto solo este grupo
  if (e.altKey) { SIDE_GROUPS.forEach((x) => (x.id === g ? sideClosed.delete(x.id) : sideClosed.add(x.id))); }
  else if (sideClosed.has(g)) sideClosed.delete(g); else sideClosed.add(g);
  saveSide();
  renderSidebar();
});
$("#sideAll").onclick = () => {
  const allClosed = SIDE_GROUPS.every((g) => sideClosed.has(g.id) || !$(`[data-side-group="${g.id}"]`));
  SIDE_GROUPS.forEach((g) => (allClosed ? sideClosed.delete(g.id) : sideClosed.add(g.id)));
  saveSide();
  renderSidebar();
};
$("#scrim").onclick = () => document.body.classList.remove("nav-open");
function togglePause() {
  state.paused = !state.paused;
  $("#liveBtn").classList.toggle("paused", state.paused);
  $("#liveTxt").textContent = state.paused ? "Pausado" : "En vivo";
  toast(state.paused ? "Actualización en pausa: los datos no se moverán" : "Actualización reanudada");
  if (!state.paused) refreshNode(true);
}
$("#liveBtn").onclick = togglePause;
document.addEventListener("visibilitychange", () => { if (!document.hidden && state.nodeId) refreshNode(); });

document.addEventListener("keydown", (e) => {
  if (!$("#editor")?.hidden) return;  // el editor maneja su propio teclado (Vim, Ctrl+S…)
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#palette").hidden ? openPalette() : closePalette(); return; }
  if (e.key === "Escape") {
    if (!$("#palette").hidden) closePalette();
    else if (state.drawer) closeDrawer();
    else if (typing) document.activeElement.blur();
    return;
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey || !$("#palette").hidden || !$("#modal").hidden) return;
  if (e.key === "/") { e.preventDefault(); openPalette(); return; }
  if (e.key.toLowerCase() === "p" && state.nodeId) { togglePause(); return; }
  if (e.key === "f" && $("[data-filter]")) { e.preventDefault(); $("[data-filter]").focus(); return; }
  const sec = SECTIONS.find((x) => x.key === e.key);
  if (sec && (state.nodeId || state.nodes[0])) location.hash = `#/n/${enc(state.nodeId || state.nodes[0].id)}/${sec.id}`;
});

// ---------------------------------------------------------------- gráficos
const SPARK_COLORS = { cpu: "--c1", mem: "--c2", swap: "--c3", cpu_temp: "--c4", gpu: "--ok", net_rx: "--c5" };
const CHARTS = {
  usage: { title: "Uso", series: [["cpu", "CPU", "--c1"], ["mem", "RAM", "--c2"], ["swap", "Swap", "--c3"], ["gpu", "GPU", "--ok"]], max: 100, fmt: (v) => fmtPct(v) },
  temp: { title: "Temperatura", series: [["cpu_temp", "CPU", "--c4"], ["gpu_temp", "GPU", "--ok"]], fmt: fmtTemp, minMax: 60 },
  net: { title: "Red", series: [["net_rx", "↓ Rx", "--c5"], ["net_tx", "↑ Tx", "--c6"]], fmt: fmtRate, fill: true },
  disk: { title: "Disco I/O", series: [["disk_r", "Lectura", "--c1"], ["disk_w", "Escritura", "--c4"]], fmt: fmtRate, fill: true },
};

function setupCanvas(cv) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== w * dpr || cv.height !== h * dpr) { cv.width = w * dpr; cv.height = h * dpr; }
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function drawCharts() {
  $$("canvas[data-chart]").forEach((cv) => drawChart(cv, CHARTS[cv.dataset.chart]));
  $$("[data-stats]").forEach((el) => {
    const cfg = CHARTS[el.dataset.stats];
    el.innerHTML = cfg.series.map(([k, n]) => {
      const v = state.hist.map((p) => p[k]).filter((x) => x != null);
      if (!v.length) return "";
      const avg = v.reduce((a, b) => a + b, 0) / v.length;
      return `<span>${n}: mín <b>${cfg.fmt(Math.min(...v))}</b> · prom <b>${cfg.fmt(avg)}</b> · máx <b>${cfg.fmt(Math.max(...v))}</b></span>`;
    }).join("");
  });
}

function drawChart(cv, cfg, hover = null) {
  const data = state.hist;
  const { ctx, w, h } = setupCanvas(cv);
  const series = cfg.series.filter(([k]) => data.some((p) => p[k] != null));
  const leg = $(`[data-legend="${cv.dataset.chart}"]`);
  if (leg) leg.innerHTML = series.map(([, n, c]) => `<span><i style="background:${css(c)}"></i>${n}</span>`).join("");
  const pad = { l: 68, r: 8, t: 8, b: 20 };
  const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
  if (data.length < 2) {
    ctx.fillStyle = css("--dim"); ctx.font = `12px ${css("--sans")}`;
    ctx.fillText("Recolectando datos…", pad.l, h / 2);
    return;
  }
  let max = cfg.max;
  if (!max) {
    max = 0;
    series.forEach(([k]) => data.forEach((p) => { if (p[k] > max) max = p[k]; }));
    max = Math.max(max * 1.15, cfg.minMax || 1024);
  }
  const t0 = data[0].t, t1 = data[data.length - 1].t;
  const x = (t) => pad.l + ((t - t0) / Math.max(t1 - t0, 1)) * pw;
  const y = (v) => pad.t + ph - (v / max) * ph;

  ctx.font = `11px ${css("--mono")}`;
  ctx.strokeStyle = css("--line"); ctx.fillStyle = css("--dim"); ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i, yy = Math.round(y(v)) + 0.5;
    ctx.beginPath(); ctx.moveTo(pad.l, yy); ctx.lineTo(w - pad.r, yy); ctx.stroke();
    ctx.textAlign = "right"; ctx.fillText(cfg.fmt(v), pad.l - 6, yy + 4);
  }
  ctx.textAlign = "center";
  for (let i = 0; i <= 4; i++) {
    const t = t0 + ((t1 - t0) / 4) * i;
    ctx.fillText(new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), Math.min(Math.max(x(t), pad.l + 18), w - pad.r - 18), h - 4);
  }

  series.forEach(([k, , c]) => {
    const color = css(c);
    ctx.beginPath();
    let started = false;
    data.forEach((p) => {
      if (p[k] == null) return;
      const xx = x(p.t), yy = y(p[k]);
      if (!started) { ctx.moveTo(xx, yy); started = true; } else ctx.lineTo(xx, yy);
    });
    ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.lineJoin = "round"; ctx.stroke();
    if (cfg.fill || series.length === 1) {
      ctx.lineTo(x(t1), y(0)); ctx.lineTo(x(t0), y(0)); ctx.closePath();
      const g = ctx.createLinearGradient(0, pad.t, 0, pad.t + ph);
      g.addColorStop(0, color + "33"); g.addColorStop(1, color + "00");
      ctx.fillStyle = g; ctx.fill();
    }
  });

  if (hover) {
    const xx = x(hover.t);
    ctx.strokeStyle = css("--muted"); ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(xx, pad.t); ctx.lineTo(xx, pad.t + ph); ctx.stroke(); ctx.setLineDash([]);
    series.forEach(([k, , c]) => {
      if (hover[k] == null) return;
      ctx.fillStyle = css(c); ctx.beginPath(); ctx.arc(xx, y(hover[k]), 3.5, 0, Math.PI * 2); ctx.fill();
    });
  }
  cv._geom = { t0, t1, pad, pw, series, cfg };
}

document.addEventListener("mousemove", (e) => {
  const tip = $("#tooltip");
  const cv = e.target.closest?.("canvas[data-chart]");
  if (!cv || !cv._geom || state.hist.length < 2) { if (tip.style.display === "block") { tip.style.display = "none"; drawCharts(); } return; }
  const r = cv.getBoundingClientRect();
  const { t0, t1, pad, pw, series, cfg } = cv._geom;
  const t = t0 + ((e.clientX - r.left - pad.l) / pw) * (t1 - t0);
  let best = state.hist[0];
  for (const p of state.hist) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
  drawChart(cv, cfg, best);
  tip.innerHTML = `<div class="t">${new Date(best.t * 1000).toLocaleString()}</div>` +
    series.map(([k, n, c]) => `<div><i style="background:${css(c)}"></i>${n}: ${cfg.fmt(best[k])}</div>`).join("");
  tip.style.display = "block";
  const tx = e.clientX + 14 + tip.offsetWidth > innerWidth ? e.clientX - tip.offsetWidth - 14 : e.clientX + 14;
  tip.style.left = tx + "px"; tip.style.top = e.clientY + 14 + "px";
});

function sparkline(cv, vals, colorVar, fixedMax = null, axis = false) {
  const pts = vals.filter((v) => v != null);
  const { ctx, w, h } = setupCanvas(cv);
  if (pts.length < 2) {
    if (axis) { ctx.fillStyle = css("--dim"); ctx.font = `11px ${css("--sans")}`; ctx.fillText("Recolectando datos…", 4, h / 2); }
    return;
  }
  const max = fixedMax || Math.max(...pts) * 1.15 || 1;
  const min = colorVar === "--c4" ? Math.min(...pts) * 0.9 : 0;
  const color = css(colorVar || "--c1");
  ctx.beginPath();
  pts.forEach((v, i) => {
    const xx = (i / (pts.length - 1)) * w, yy = h - ((v - min) / (max - min || 1)) * (h - 2) - 1;
    i ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy);
  });
  ctx.strokeStyle = color + "bb"; ctx.lineWidth = 1.3; ctx.stroke();
  ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.closePath();
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, color + "33"); g.addColorStop(1, color + "00");
  ctx.fillStyle = g; ctx.fill();
  if (axis) { ctx.fillStyle = css("--dim"); ctx.font = `10px ${css("--mono")}`; ctx.textAlign = "right"; ctx.fillText(`máx ${fmtPct(Math.max(...pts), 1)}`, w - 4, 11); }
}

window.addEventListener("resize", () => { drawCharts(); if (state.sec === "overview") update(); });
// se arranca cuando todos los scripts (incluido manage.js) están cargados
window.addEventListener("DOMContentLoaded", async () => {
  $("#loginForm").onsubmit = doLogin;
  $("#authBtn").onclick = doLogout;
  $("#pwBtn").onclick = () => window.changeOwnPassword?.();
  // error que vuelve del login con GitHub (/?login_error=...)
  const err = new URLSearchParams(location.search).get("login_error");
  if (err) history.replaceState(null, "", location.pathname + location.hash);
  try { state.me = await api("/api/me"); } catch { state.me = null; }
  if (!state.me?.perms) { showLogin(err || ""); return; }
  route();
});
