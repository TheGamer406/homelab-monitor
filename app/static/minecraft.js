"use strict";
// Minecraft: estado, jugadores (vida, inventario…), mods con actualizaciones, consola y ajustes.
// Lee y actúa a través del ejecutor (/x/mc/...); las actualizaciones de mods las consulta el hub
// en Modrinth (/api/minecraft/updates) porque el ejecutor no tiene red.

const mc = {
  servers: null, server: localStorage.getItem("hm-mc") || null, data: null, node: null,
  tab: "overview", mods: null, upd: null, updErr: null, modFilter: "", modState: "all", restartNeeded: false,
  log: "", logFilter: "", logAuto: true, logRcon: false, out: [], hist: [], histIdx: -1, propFilter: "",
  player: {}, timer: null, loading: false,
};
const MC_TABS = [["overview", "Resumen"], ["players", "Jugadores"], ["mods", "Mods"], ["console", "Consola"], ["settings", "Ajustes"]];
const MC_DIM = { "minecraft:overworld": "Overworld", "minecraft:the_nether": "Nether", "minecraft:the_end": "End" };
const MC_GM = { survival: "Supervivencia", creative: "Creativo", adventure: "Aventura", spectator: "Espectador" };
const mcDim = (d) => MC_DIM[d] || (d ? String(d).replace(/^minecraft:/, "") : "—");
const mcTicks = (t) => (t == null ? "—" : fmtDur(t / 20));
const mcName = (id) => {
  const [ns, n] = String(id).includes(":") ? String(id).split(":") : ["minecraft", id];
  return n.replace(/_/g, " ") + (ns !== "minecraft" ? ` (${ns})` : "");
};
const mcSrv = () => mc.data || mc.servers?.find((s) => s.name === mc.server);

Object.assign(SHELLS, {
  minecraft: () => `
    <div class="page-head"><div><h1>${icon("cube").replace("<svg", '<svg width="22" height="22" style="vertical-align:-3px;margin-right:6px"')}Minecraft</h1><p id="mcSum">Servidores de Minecraft en contenedores de este nodo.</p></div>
      <div class="btn-row"><span id="mcPick"></span><button class="btn" id="mcReload">${icon("refresh")} Actualizar</button></div></div>
    <div class="tabs" id="mcTabs">${MC_TABS.map(([k, l]) => `<button data-mctab="${k}" class="${mc.tab === k ? "on" : ""}">${l}</button>`).join("")}</div>
    <div id="mcBody"><div class="empty">Cargando…</div></div>`,
});

LOADERS.minecraft = async () => {
  $("#mcReload").onclick = () => { mc.mods = null; LOADERS.minecraft(); };
  $("#mcTabs").onclick = (e) => {
    const b = e.target.closest("[data-mctab]");
    if (!b) return;
    mc.tab = b.dataset.mctab;
    $$("#mcTabs button").forEach((x) => x.classList.toggle("on", x === b));
    mcRender();
  };
  const blocked = manageBlocked("minecraft");
  if (blocked) { $("#mcBody").innerHTML = blocked; return; }
  if (mc.node !== state.nodeId) Object.assign(mc, { servers: null, data: null, mods: null, upd: null, player: {}, node: state.nodeId });
  try {
    mc.servers = (await apiX("mc/servers")).servers;
  } catch (e) { $("#mcBody").innerHTML = `<div class="notice crit">${icon("warn")}<div>${esc(e.message)}</div></div>`; return; }
  if (!mc.servers.length) {
    $("#mcPick").innerHTML = "";
    $("#mcBody").innerHTML = `<div class="big-empty">${icon("cube")}<b>No hay servidores de Minecraft en este nodo</b>
      Se detectan los contenedores de <code>itzg/minecraft-server</code> o con la etiqueta <code>homelab.minecraft=true</code>
      que tengan una carpeta montada en <code>/data</code>.</div>`;
    return;
  }
  if (!mc.servers.some((s) => s.name === mc.server)) mc.server = mc.servers[0].name;
  $("#mcPick").innerHTML = mc.servers.length < 2 ? "" : `<select class="input" id="mcServer" style="width:auto">${mc.servers.map((s) => `<option ${s.name === mc.server ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select>`;
  if ($("#mcServer")) $("#mcServer").onchange = (e) => { mc.server = e.target.value; localStorage.setItem("hm-mc", mc.server); Object.assign(mc, { data: null, mods: null, upd: null }); LOADERS.minecraft(); };
  await mcLoad();
  mcStartTimer();
};

async function mcLoad() {
  if (mc.loading) return;
  mc.loading = true;
  try {
    // TPS va por RCON y cada consulta deja líneas en el log del servidor: solo cada 30 s
    const wantTps = !mc.tpsAt || Date.now() - mc.tpsAt > 30000;
    const d = await apiX(`mc/status?name=${enc(mc.server)}${wantTps ? "&tps=1" : ""}`);
    if (d.live.tps == null && mc.data?.name === d.name) d.live.tps = mc.data.live.tps;
    else if (wantTps) mc.tpsAt = Date.now();
    mc.data = d;
    mc.err = null;
  } catch (e) { mc.err = e.message; }
  mc.loading = false;
  if (state.sec !== "minecraft") return;
  mcSummary();
  if (mc.tab === "overview" || mc.tab === "players") mcRender();
}

function mcStartTimer() {
  clearInterval(mc.timer);
  mc.timer = setInterval(() => {
    if (state.sec !== "minecraft") { clearInterval(mc.timer); mc.timer = null; return; }
    if (state.paused || document.hidden || $("#modal").hidden === false) return;
    if (mc.tab === "console" && mc.logAuto) mcLoadLog();
    else if (mc.tab === "overview" || mc.tab === "players") mcLoad();
  }, 10000);
}

function mcSummary() {
  const d = mc.data;
  if (!d) return;
  const l = d.live || {};
  $("#mcSum").textContent = `${d.name} · ${d.type === "NEOFORGE" ? "NeoForge" : d.type} ${d.version}` +
    (d.running ? ` · ${l.online ?? "?"}/${l.max ?? d.properties["max-players"] ?? "?"} jugadores` : " · parado");
}

function mcRender() {
  const body = $("#mcBody");
  if (!body) return;
  if (mc.err && !mc.data) { body.innerHTML = `<div class="notice crit">${icon("warn")}<div>${esc(mc.err)}</div></div>`; return; }
  if (!mc.data) { body.innerHTML = `<div class="empty">Cargando…</div>`; return; }
  ({ overview: mcOverview, players: mcPlayers, mods: mcMods, console: mcConsole, settings: mcSettings })[mc.tab]();
}

// ---------------------------------------------------------------- resumen
function mcWarnings(d) {
  const p = d.properties, out = [];
  const exposed = (d.ports || []).some((x) => x.container.startsWith("25565") && (!x.ip || x.ip === "0.0.0.0" || x.ip === "::"));
  if (p["online-mode"] === "false" && p["white-list"] !== "true") {
    out.push(["crit", `<b>Cualquiera puede entrar con el nombre que quiera.</b> El servidor está en <code>online-mode=false</code> (no comprueba cuentas de Mojang)
      y sin lista blanca${exposed ? ", y el puerto 25565 está publicado en todas las interfaces (Docker se salta ufw)" : ""}.
      Alguien podría conectarse con el nombre de un operador y tener sus permisos.
      Activa la lista blanca (añade antes a tus jugadores) o pon <code>online-mode=true</code> si todos tienen cuenta oficial.`]);
  }
  if (p["enable-rcon"] === "true" && (d.ports || []).some((x) => x.container.startsWith(p["rcon.port"] || "25575"))) {
    out.push(["crit", `<b>El puerto de RCON está publicado.</b> Con la contraseña se controla el servidor entero; no lo publiques, el panel no lo necesita.`]);
  }
  return out.map(([c, t]) => `<div class="notice ${c}">${icon("shield")}<div>${t}</div></div>`).join("");
}

function mcOverview() {
  const d = mc.data, p = d.properties, l = d.live || {};
  const tps = (l.tps || []).find((x) => /overall/i.test(x.dim)) || (l.tps || [])[0];
  const enabledMods = mc.mods ? mc.mods.filter((m) => m.enabled).length : null;
  const online = d.players.filter((x) => x.online);
  const ldr = d.type === "NEOFORGE" ? "NeoForge" : d.type === "FORGE" ? "Forge" : d.type === "FABRIC" ? "Fabric" : d.type;
  const newer = mc.upd?.loader_latest && d.loader_version && mc.upd.loader_latest !== d.loader_version ? mc.upd.loader_latest : null;
  const kpi = (lbl, ic, val, sub, cls = "") => `<div class="kpi ${cls}"><div class="lbl">${lbl}${icon(ic)}</div><div class="val">${val}</div><div class="sub">${sub}</div></div>`;
  $("#mcBody").innerHTML = `
    ${mc.err ? `<div class="notice warn">${icon("warn")}<div>${esc(mc.err)}</div></div>` : ""}
    ${!d.running ? `<div class="notice warn">${icon("warn")}<div><b>El servidor está parado.</b> Los datos de jugadores y mods son los guardados en disco.</div></div>` : ""}
    ${l.error && d.running ? `<div class="notice warn">${icon("warn")}<div><b>No responde por RCON:</b> ${esc(l.error)}. Si acaba de arrancar, espera a que cargue el mundo.</div></div>` : ""}
    ${mcWarnings(d)}
    ${mc.restartNeeded ? `<div class="notice info">${icon("restart")}<div><b>Hay cambios en los mods.</b> Reinicia el servidor para aplicarlos.</div></div>` : ""}
    <div class="kpis">
      ${kpi("Estado", "server", d.running ? "En marcha" : "Parado", d.running ? `desde ${fmtAgo(d.started).replace("hace ", "")}` : esc(d.state), d.running ? "" : "warn")}
      ${kpi("Jugadores", "user", `${l.online ?? "—"}<small>/${l.max ?? p["max-players"] ?? "?"}</small>`, esc(l.names?.join(", ") || "nadie conectado"))}
      ${kpi("TPS", "processes", tps ? tps.tps.toFixed(1) : "—", tps ? `${tps.mspt.toFixed(1)} ms/tick` : "sin datos", tps ? (tps.tps < 15 ? "crit" : tps.tps < 19 ? "warn" : "") : "")}
      ${kpi("Versión", "cube", esc(d.version || "—"), `${esc(ldr)} ${esc(d.loader_version || "")}${newer ? ` → ${esc(newer)}` : ""}`, newer ? "warn" : "")}
      ${kpi("Mods", "list", enabledMods ?? "—", mc.upd ? `${Object.values(mc.upd.mods).filter((x) => x.update).length} con actualización` : "abre la pestaña Mods")}
      ${kpi("Memoria", "memory", esc(d.memory || "—"), "asignada a Java")}
    </div>
    <div class="grid-2" style="margin-top:14px">
      <div class="stack">
        <div class="card"><div class="card-title">Conectados ahora <span class="count">${online.length}</span></div>
          ${online.length ? online.map(mcPlayerRow).join("") : `<div class="empty">Nadie conectado</div>`}</div>
        <div class="card"><div class="card-title">Rendimiento por dimensión</div>
          ${(l.tps || []).length ? l.tps.filter((x) => !/overall/i.test(x.dim)).map((x) => `<div class="row"><span>${esc(x.dim)}</span><span class="mono">${x.tps.toFixed(1)} TPS · ${x.mspt.toFixed(1)} ms</span></div>${bar(x.mspt / 50 * 100, 70, 100)}`).join("") : `<div class="empty">Sin datos de TPS</div>`}</div>
      </div>
      <div class="stack">
        <div class="card"><div class="card-title">Acciones rápidas</div>
          <div class="btn-row" style="margin-bottom:10px">
            ${d.running ? `<button class="btn sm" data-mc="say">${icon("send")} Anunciar</button>
            <button class="btn sm" data-mc="save">${icon("download")} Guardar mundo</button>
            <button class="btn sm" data-mc="restart">${icon("restart")} Reiniciar</button>
            <button class="btn sm danger" data-mc="stop">${icon("stop")} Parar</button>` : `<button class="btn sm ok" data-mc="start">${icon("play")} Iniciar</button>`}
          </div>
          ${d.running ? `<div class="mc-quick">
            <span class="muted">Hora</span>${["day", "noon", "night", "midnight"].map((v) => `<button class="btn sm ghost" data-mc="time" data-v="${v}">${{ day: "Día", noon: "Mediodía", night: "Noche", midnight: "Medianoche" }[v]}</button>`).join("")}
            <span class="muted">Clima</span>${["clear", "rain", "thunder"].map((v) => `<button class="btn sm ghost" data-mc="weather" data-v="${v}">${{ clear: "Despejado", rain: "Lluvia", thunder: "Tormenta" }[v]}</button>`).join("")}
            <span class="muted">Dificultad</span>${["peaceful", "easy", "normal", "hard"].map((v) => `<button class="btn sm ghost ${p.difficulty === v ? "on" : ""}" data-mc="difficulty" data-v="${v}">${{ peaceful: "Pacífica", easy: "Fácil", normal: "Normal", hard: "Difícil" }[v]}</button>`).join("")}
            <span class="muted">Lista blanca</span><button class="btn sm ghost ${p["white-list"] === "true" ? "on" : ""}" data-mc="whitelist_on">Activar</button><button class="btn sm ghost ${p["white-list"] !== "true" ? "on" : ""}" data-mc="whitelist_off">Desactivar</button>
          </div>` : ""}
        </div>
        <div class="card"><div class="card-title">Servidor</div><dl class="kv">
          <dt>MOTD</dt><dd>${esc(p.motd || "—")}</dd>
          <dt>Puerto</dt><dd>${esc(p["server-port"] || "25565")}${(d.ports || []).length ? ` · publicado: ${d.ports.map((x) => esc(`${x.ip || "*"}:${x.host}`)).join(", ")}` : ""}</dd>
          <dt>Modo / dificultad</dt><dd>${esc(MC_GM[p.gamemode] || p.gamemode || "—")} · ${esc(p.difficulty || "—")}</dd>
          <dt>Cuentas oficiales</dt><dd>${p["online-mode"] === "false" ? '<span style="color:var(--crit)">no (online-mode=false)</span>' : "sí"}</dd>
          <dt>Lista blanca</dt><dd>${p["white-list"] === "true" ? `sí · ${d.whitelist} jugadores` : "no"}</dd>
          <dt>Operadores</dt><dd>${d.ops}</dd>
          <dt>Baneados</dt><dd>${d.bans.length} jugadores · ${d.banned_ips} IPs</dd>
          <dt>Distancias</dt><dd>vista ${esc(p["view-distance"] || "—")} · simulación ${esc(p["simulation-distance"] || "—")}</dd>
          <dt>Mundo</dt><dd>${esc(p["level-name"] || "world")}${p["level-seed"] ? ` · semilla ${copy(p["level-seed"])}` : ""}</dd>
          <dt>Carpeta</dt><dd>${copy(d.data_dir)}</dd>
          ${d.compose_dir ? `<dt>Compose</dt><dd>${copy(d.compose_dir)}</dd>` : ""}
          <dt>Imagen</dt><dd>${esc(d.image)}</dd>
        </dl></div>
      </div>
    </div>`;
}

function mcHearts(h, max = 20) {
  const v = Math.max(0, Math.min(h ?? 0, max));
  return `<span class="mc-hp" title="${h ?? "?"} / ${max}"><i style="width:${v / max * 100}%"></i></span>`;
}

function mcPlayerRow(x) {
  return `<div class="row mc-prow" data-open="mcplayer:${esc(x.uuid || "name:" + x.name)}">
    <span><span class="dot ${x.online ? "ok" : "idle"}"></span> <b>${esc(x.name || x.uuid?.slice(0, 8) || "?")}</b>${x.op ? ' <span class="tag ok">op</span>' : ""}</span>
    <span class="mc-mini">${x.health != null ? `${mcHearts(x.health)} <span class="mono dim">${x.health}</span>` : ""}${x.xp_level != null ? ` <span class="tag">nv ${x.xp_level}</span>` : ""} <span class="dim">${esc(mcDim(x.dimension))}</span></span></div>`;
}

// ------------------------------------------------------------- jugadores
function mcPlayers() {
  const d = mc.data;
  const rows = d.players;
  $("#mcBody").innerHTML = `
    <div class="card table-wrap"><table class="tbl"><thead><tr><th>Jugador</th><th>Vida</th><th class="hide-sm">Comida</th><th>Nivel</th><th class="hide-sm">Dimensión</th><th class="hide-sm">Modo</th><th class="hide-sm">Tiempo jugado</th><th class="hide-sm">Última vez</th><th class="chev"></th></tr></thead><tbody>
    ${rows.map((x) => `<tr data-open="mcplayer:${esc(x.uuid || "name:" + x.name)}">
      <td><span class="dot ${x.online ? "ok" : "idle"}"></span> <span class="name">${esc(x.name || x.uuid?.slice(0, 8) || "?")}</span>
        ${x.op ? ' <span class="tag ok" title="Operador">op</span>' : ""}${x.whitelisted ? ' <span class="tag">lista blanca</span>' : ""}</td>
      <td>${x.health != null ? `${mcHearts(x.health)} <span class="mono dim">${x.health}</span>` : dash}</td>
      <td class="hide-sm mono">${x.food ?? "—"}</td>
      <td class="mono">${x.xp_level ?? "—"}</td>
      <td class="hide-sm">${esc(mcDim(x.dimension))}</td>
      <td class="hide-sm">${esc(MC_GM[x.gamemode] || x.gamemode || "—")}</td>
      <td class="hide-sm mono">${mcTicks(x.play_time)}</td>
      <td class="hide-sm dim">${x.online ? "conectado" : x.seen ? fmtAgo(x.seen) : "—"}</td>
      <td class="chev">${icon("chev").replace("<svg", '<svg width="14" height="14"')}</td></tr>`).join("") || `<tr><td colspan="9" class="empty">Aún no ha entrado nadie</td></tr>`}
    </tbody></table></div>
    <p class="dim" style="font-size:12px">Los datos de quien no está conectado son los que guardó el servidor (cada ~5 minutos y al salir). Haz clic en un jugador para ver su inventario.</p>
    <div class="card" style="margin-top:14px"><div class="card-title">Baneados <span class="count">${d.bans.length}</span>
      ${d.running ? `<button class="btn sm" data-mc="ban-new">${icon("shield")} Banear a alguien</button>` : ""}</div>
      ${d.bans.length ? d.bans.map((b) => `<div class="row"><span><b>${esc(b.name)}</b> <span class="dim">${esc(b.reason || "")} · ${esc(b.source || "")} · ${esc((b.created || "").slice(0, 10))}</span></span>
        ${d.running ? `<button class="btn sm ghost" data-mc="pardon" data-p="${esc(b.name)}">Perdonar</button>` : ""}</div>`).join("") : `<div class="empty">Nadie baneado</div>`}
    </div>`;
}

// ficha de jugador
const MC_COLORS = [[/netherite/, "#8b6f8f"], [/diamond/, "#4fd1c5"], [/emerald/, "#34d399"], [/gold|golden/, "#facc15"],
  [/iron|chain/, "#cbd5e1"], [/copper/, "#fb923c"], [/redstone/, "#f87171"], [/lapis/, "#60a5fa"], [/enchanted|book/, "#a78bfa"],
  [/wood|log|plank|stick|oak|spruce|birch/, "#b08968"], [/stone|cobble|deepslate/, "#94a3b8"], [/torch|lantern/, "#fbbf24"],
  [/potion|bottle/, "#f472b6"], [/apple|bread|beef|pork|chicken|mutton|cod|salmon|carrot|potato|steak|stew|pie|cookie/, "#f59e0b"]];
const mcColor = (id) => (MC_COLORS.find(([re]) => re.test(id)) || [null, "var(--muted)"])[1];

function mcItem(it, label = "") {
  if (!it) return `<div class="mc-slot empty" title="${esc(label)}"></div>`;
  const short = it.id.split(":").pop().replace(/_/g, " ");
  const ench = Object.entries(it.ench || {}).map(([k, v]) => `${k.split(":").pop().replace(/_/g, " ")} ${v}`);
  const tip = [it.name ? `«${it.name}»` : "", mcName(it.id) + (it.count > 1 ? ` ×${it.count}` : ""), ...ench, it.damage ? `desgaste: ${it.damage}` : "", label].filter(Boolean).join("\n");
  return `<div class="mc-slot ${ench.length ? "ench" : ""}" title="${esc(tip)}" style="--ic:${mcColor(it.id)}">
    <span class="mc-iname" lang="en">${esc(it.name || short)}</span>${it.count > 1 ? `<b>${it.count}</b>` : ""}${it.damage ? `<i class="mc-dmg"></i>` : ""}</div>`;
}

function mcGrid(items, from, to, cols = 9) {
  const by = Object.fromEntries((items || []).filter((i) => i.slot != null).map((i) => [i.slot, i]));
  let h = `<div class="mc-grid" style="--cols:${cols}">`;
  for (let s = from; s <= to; s++) h += mcItem(by[s]);
  return h + "</div>";
}

DRAWERS.mcplayer = (_s, key) => {
  const d = mc.player[key];
  const base = mc.data?.players.find((x) => (x.uuid || "name:" + x.name) === key) || {};
  const name = d?.name || base.name || key.replace(/^name:/, "");
  const title = `<h3><span class="dot ${base.online ? "ok" : "idle"}"></span>${esc(name)}</h3><div class="sub">${base.online ? "conectado" : "desconectado"}${d?.live ? " · datos en vivo" : d?.saved ? ` · guardado ${fmtAgo(d.saved)}` : ""}${base.op ? " · operador" : ""}</div>`;
  const running = mc.data?.running;
  const b = (a, label, ic, cls = "", extra = "") => `<button class="btn sm ${cls}" data-mcp="${a}" ${extra}>${icon(ic)} ${label}</button>`;
  const actions = !running ? "" : `<div class="btn-row" style="margin-bottom:14px">
    ${base.online ? b("heal", "Curar", "heart", "ok") + b("feed", "Alimentar", "plus") + b("kick", "Expulsar", "stop") : ""}
    ${base.op ? b("deop", "Quitar op", "shield") : b("op", "Hacer op", "shield")}
    ${base.whitelisted ? b("whitelist_remove", "Quitar de lista blanca", "list") : b("whitelist_add", "A la lista blanca", "list")}
    ${b("ban", "Banear", "trash", "danger")}
    ${base.online ? `<select class="input sm" data-mcp-gm style="width:auto">${Object.entries(MC_GM).map(([k, v]) => `<option value="${k}" ${(d?.gamemode || base.gamemode) === k ? "selected" : ""}>${v}</option>`).join("")}</select>` : ""}
  </div>`;
  if (!d) {
    return { title, body: actions + (key.startsWith("name:") ? `<div class="empty">Acaba de entrar: aún no hay datos guardados.</div>` : `<div class="empty">Cargando…</div>`),
      after: () => { if (!key.startsWith("name:")) mcLoadPlayer(key); } };
  }
  if (d.error) return { title, body: actions + `<div class="notice warn">${icon("warn")}<div>${esc(d.error)}</div></div>` };
  const st = d.stats || {};
  const xpPct = Math.round((d.xp_progress || 0) * 100);
  return { title, body: actions + `
    <div class="mc-stats">
      <div><span class="muted">Vida</span>${mcHearts(d.health)}<b class="mono">${d.health} / 20</b></div>
      <div><span class="muted">Comida</span><span class="mc-hp food"><i style="width:${(d.food ?? 0) / 20 * 100}%"></i></span><b class="mono">${d.food ?? "—"} / 20</b></div>
      <div><span class="muted">Nivel</span><span class="mc-hp xp"><i style="width:${xpPct}%"></i></span><b class="mono">${d.xp_level ?? 0} <small class="dim">(${xpPct}%)</small></b></div>
    </div>
    <div class="card"><dl class="kv">
      <dt>Dimensión</dt><dd>${esc(mcDim(d.dimension))}</dd>
      <dt>Posición</dt><dd>${d.pos ? copy(d.pos.map(Math.round).join(" ")) : "—"}</dd>
      <dt>Modo</dt><dd>${esc(MC_GM[d.gamemode] || d.gamemode || "—")}${d.flying ? " · volando" : ""}</dd>
      <dt>Tiempo jugado</dt><dd>${mcTicks(st.play_time)}</dd>
      <dt>Muertes</dt><dd>${st.deaths ?? 0}${st.last_death != null ? ` · última hace ${mcTicks(st.last_death)}` : ""}</dd>
      <dt>Criaturas matadas</dt><dd>${st.mob_kills ?? 0}${st.player_kills ? ` · jugadores ${st.player_kills}` : ""}</dd>
      <dt>Distancia a pie</dt><dd>${st.walk != null ? (st.walk / 100000).toFixed(1) + " km" : "—"}</dd>
      <dt>UUID</dt><dd>${copy(d.uuid)}</dd>
    </dl></div>
    <div class="card"><div class="card-title">Equipo</div>
      <div class="mc-grid" style="--cols:5">${["head", "chest", "legs", "feet", "offhand"].map((k) => mcItem(d.armor?.[k], { head: "Casco", chest: "Pechera", legs: "Grebas", feet: "Botas", offhand: "Mano izquierda" }[k])).join("")}</div></div>
    <div class="card"><div class="card-title">Inventario <span class="count">${d.inventory.length} huecos usados</span></div>
      ${mcGrid(d.inventory, 9, 35)}
      <div style="height:8px"></div>
      ${mcGrid(d.inventory, 0, 8).replace(`mc-grid"`, `mc-grid hotbar"`)}
    </div>
    ${d.curios?.length ? `<div class="card"><div class="card-title">Curios <span class="count">${d.curios.length}</span></div><div class="mc-grid" style="--cols:9">${d.curios.map((i) => mcItem(i)).join("")}</div></div>` : ""}
    <div class="card"><div class="card-title">Cofre de Ender <span class="count">${d.ender.length}</span></div>${mcGrid(d.ender, 0, 26)}</div>
    <p class="dim" style="font-size:12px">Pasa el ratón por un objeto para ver encantamientos y desgaste.</p>` };
};

async function mcLoadPlayer(key) {
  try { mc.player[key] = await apiX(`mc/player?name=${enc(mc.server)}&uuid=${enc(key)}`); } catch (e) { mc.player[key] = { error: e.message }; }
  if (state.drawer?.type === "mcplayer" && state.drawer.key === key) { $("#drawerBody").dataset.k = ""; renderDrawer(); }
}

// -------------------------------------------------------------------- mods
function mcMods() {
  const body = $("#mcBody");
  if (!mc.mods) {
    body.innerHTML = `<div class="empty">Leyendo mods… (la primera vez calcula los hashes de cada .jar)</div>`;
    apiX(`mc/mods?name=${enc(mc.server)}`).then((r) => { mc.mods = r.mods; if (mc.tab === "mods") mcMods(); })
      .catch((e) => { body.innerHTML = `<div class="notice crit">${icon("warn")}<div>${esc(e.message)}</div></div>`; });
    return;
  }
  const d = mc.data, up = mc.upd?.mods || {};
  const info = (m) => up[m.sha1];
  const proj = (m) => mc.upd?.projects?.[info(m)?.project];
  const withUpd = mc.mods.filter((m) => info(m)?.update);
  const counts = { all: mc.mods.length, on: mc.mods.filter((m) => m.enabled).length, off: mc.mods.filter((m) => !m.enabled).length, upd: withUpd.length };
  const q = mc.modFilter.toLowerCase();
  const items = mc.mods.filter((m) => (mc.modState === "all" || (mc.modState === "on" ? m.enabled : mc.modState === "off" ? !m.enabled : info(m)?.update))
    && match(q, m.name || "", m.id || "", m.file, m.authors || ""));
  const newer = mc.upd?.loader_latest && d.loader_version && mc.upd.loader_latest !== d.loader_version;
  const updCell = (m) => {
    const u = info(m);
    if (!mc.upd) return dash;
    if (!u || !u.found) return `<span class="dim" title="Este archivo no está publicado en Modrinth (CurseForge u otro sitio)">no está en Modrinth</span>`;
    const link = `https://modrinth.com/mod/${proj(m)?.slug || u.project}`;
    if (!u.update) return `<a class="tag ok" href="${esc(link)}" target="_blank" rel="noopener">al día</a>`;
    return `<a class="tag warn" href="${esc(u.changelog_url || link)}" target="_blank" rel="noopener" title="Publicada ${esc((u.latest_date || "").slice(0, 10))}${u.latest_type && u.latest_type !== "release" ? " · " + u.latest_type : ""}\n${esc(u.latest_file || "")}">→ ${esc(u.latest)}</a>`;
  };
  body.innerHTML = `
    ${mc.restartNeeded ? `<div class="notice info">${icon("restart")}<div><b>Cambios pendientes.</b> Reinicia el servidor (pestaña Resumen) para que se apliquen.</div></div>` : ""}
    <div class="notice">${icon("cube")}<div><b>${d.type === "NEOFORGE" ? "NeoForge" : esc(d.type)} ${esc(d.loader_version || "")}</b> para Minecraft ${esc(d.version)}
      ${mc.upd ? (newer ? ` · <span style="color:var(--warn)">hay una versión más nueva: <b>${esc(mc.upd.loader_latest)}</b></span>. Cámbiala en <code>NEOFORGE_VERSION</code> del compose y recrea el contenedor.` : mc.upd.loader_latest ? " · es la última" : "") : ""}
      <br><span class="dim">Ojo: si actualizas o quitas un mod que también está en el cliente, los jugadores tienen que tener la misma versión para entrar.</span></div></div>
    ${mc.updErr ? `<div class="notice warn">${icon("warn")}<div>${esc(mc.updErr)}</div></div>` : ""}
    <div class="toolbar">
      <label class="search">${icon("search")}<input type="search" id="mcModFilter" placeholder="Nombre, id o autor…" value="${esc(mc.modFilter)}"></label>
      ${seg("mcModState", [["all", `Todos<span class="n">${counts.all}</span>`], ["on", `Activos<span class="n">${counts.on}</span>`], ["off", `Desactivados<span class="n">${counts.off}</span>`], ["upd", `Con actualización<span class="n">${mc.upd ? counts.upd : "?"}</span>`]], mc.modState)}
      <span class="grow"></span>
      <button class="btn sm" id="mcCheckUpd">${icon("refresh")} ${mc.upd ? "Volver a buscar" : "Buscar actualizaciones"}</button>
    </div>
    <div class="card table-wrap"><table class="tbl"><thead><tr><th>Mod</th><th>Versión</th><th>Actualización</th><th class="hide-sm">Tamaño</th><th>Estado</th></tr></thead><tbody>
    ${items.map((m) => `<tr class="${m.enabled ? "" : "mc-off"}">
      <td>${proj(m)?.icon ? `<img class="mc-icon" src="${esc(proj(m).icon)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ""}<span class="name" title="${esc(m.description || "")}">${esc(m.name || m.id || m.file)}</span>
        <div class="dim mono trunc" style="font-size:11px;max-width:420px">${esc(m.file)}${m.authors ? ` · ${esc(m.authors)}` : ""}</div></td>
      <td class="mono">${esc(m.version || "—")}</td>
      <td>${updCell(m)}</td>
      <td class="hide-sm mono dim">${fmtBytes(m.size)}</td>
      <td><button class="btn sm ${m.enabled ? "ghost" : ""}" data-mc-mod="${esc(m.file)}" data-on="${m.enabled ? 0 : 1}" title="${m.enabled ? "Desactivar (se renombra a .jar.disabled)" : "Activar"}">${m.enabled ? '<span class="dot ok"></span> Activo' : '<span class="dot idle"></span> Desactivado'}</button></td>
    </tr>`).join("") || `<tr><td colspan="5" class="empty">Sin resultados</td></tr>`}
    </tbody></table></div>
    ${mc.upd ? `<p class="dim" style="font-size:12px">Comprobado ${fmtAgo(mc.upd.checked)} en Modrinth por el hash de cada archivo, para ${esc(d.type.toLowerCase())} ${esc(d.version)}. Solo se envían los hashes.</p>` : ""}`;
  $("#mcModFilter").oninput = (e) => { mc.modFilter = e.target.value; const pos = e.target.selectionStart; mcMods(); const f = $("#mcModFilter"); f.focus(); f.setSelectionRange(pos, pos); };
  $("#mcModState").onclick = (e) => { const b = e.target.closest("button"); if (b) { mc.modState = b.dataset.v; mcMods(); } };
  $("#mcCheckUpd").onclick = mcCheckUpdates;
}

async function mcCheckUpdates() {
  const btn = $("#mcCheckUpd");
  if (btn) { btn.disabled = true; btn.textContent = "Buscando…"; }
  try {
    mc.upd = await postJSON("/api/minecraft/updates", { hashes: mc.mods.map((m) => m.sha1), loader: mc.data.type.toLowerCase(), game_version: mc.data.version });
    mc.updErr = null;
  } catch (e) { mc.updErr = `No se pudo consultar Modrinth: ${e.message}`; }
  if (mc.tab === "mods") mcMods();
}

// ----------------------------------------------------------------- consola
function mcConsole() {
  const d = mc.data;
  $("#mcBody").innerHTML = `
    <div class="toolbar">
      <label class="search">${icon("search")}<input type="search" id="mcLogFilter" placeholder="Filtrar el log…" value="${esc(mc.logFilter)}"></label>
      ${seg("mcLogAuto", [["1", "En vivo"], ["0", "Pausado"]], mc.logAuto ? "1" : "0")}
      <label class="muted" style="font-size:12px"><input type="checkbox" id="mcLogRcon" ${mc.logRcon ? "checked" : ""}> Líneas de RCON</label>
      <button class="btn sm ghost" id="mcLogCopy">Copiar</button>
    </div>
    <div class="logbox mc-log" id="mcLog">Cargando…</div>
    <form class="mc-cmd" id="mcCmdForm" autocomplete="off">
      <span class="mono dim">/</span><input class="input" id="mcCmd" placeholder="${d.running ? "Comando del juego: list, say hola, give Jugador minecraft:bread 5…  (↑ historial)" : "El servidor está parado"}" ${d.running ? "" : "disabled"} spellcheck="false">
      <button class="btn primary sm" ${d.running ? "" : "disabled"}>${icon("send")} Enviar</button>
    </form>
    <div class="logbox mc-out" id="mcOut" ${mc.out.length ? "" : "hidden"}>${mcOutHtml()}</div>
    <p class="dim" style="font-size:12px">Los comandos se envían por RCON como operador y quedan en el Registro. Son comandos del juego, no del servidor (no hay shell).</p>`;
  $("#mcLogFilter").oninput = (e) => { mc.logFilter = e.target.value; mcShowLog(); };
  $("#mcLogAuto").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; mc.logAuto = b.dataset.v === "1"; $$("#mcLogAuto button").forEach((x) => x.classList.toggle("on", x === b)); };
  $("#mcLogCopy").onclick = () => copyText(mc.log);
  $("#mcLogRcon").onchange = (e) => { mc.logRcon = e.target.checked; mcShowLog(); };
  $("#mcCmdForm").onsubmit = mcSend;
  $("#mcCmd").onkeydown = (e) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    if (!mc.hist.length) return;
    mc.histIdx = Math.max(-1, Math.min(mc.hist.length - 1, mc.histIdx + (e.key === "ArrowUp" ? 1 : -1)));
    e.target.value = mc.histIdx < 0 ? "" : mc.hist[mc.histIdx];
  };
  mcLoadLog();
}

const mcOutHtml = () => mc.out.map((o) => `<span class="ts">&gt; ${esc(o.cmd)}</span>\n${o.err ? `<span class="err">${esc(o.text)}</span>` : esc(o.text || "(sin respuesta)")}`).join("\n");

async function mcSend(e) {
  e.preventDefault();
  const inp = $("#mcCmd"), cmd = inp.value.trim();
  if (!cmd) return;
  inp.value = "";
  mc.hist = [cmd, ...mc.hist.filter((x) => x !== cmd)].slice(0, 50);
  mc.histIdx = -1;
  let out;
  try { out = { cmd, text: (await apiX("mc/console", { method: "POST", body: { name: mc.server, command: cmd } })).output }; }
  catch (err) { out = { cmd, text: err.message, err: true }; }
  mc.out = [...mc.out, out].slice(-30);
  const box = $("#mcOut");
  if (box) { box.hidden = false; box.innerHTML = mcOutHtml(); box.scrollTop = box.scrollHeight; }
  setTimeout(mcLoadLog, 400);
}

async function mcLoadLog() {
  try { mc.log = await apiX(`mc/log?name=${enc(mc.server)}&lines=500`); } catch (e) { mc.log = `Error: ${e.message}`; }
  mcShowLog();
}

function mcShowLog() {
  const box = $("#mcLog");
  if (!box) return;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const q = mc.logFilter.toLowerCase();
  const lines = mc.log.split("\n").filter((l) => (!q || l.toLowerCase().includes(q)) && (mc.logRcon || !/\[RCON (Listener|Client)/.test(l)));
  box.innerHTML = lines.map((l) => {
    // [fecha] [hilo/NIVEL] [paquete.Clase/]: texto  ->  hora · NIVEL · Clase: texto
    const h = esc(l).replace(/^\[\d{2}\w{3}\d{4} ([\d:]+)\.\d+\] \[([^\]/]+)\/(\w+)\] \[(?:[\w.$]+\.)?([\w$]+)\/?[^\]]*\]:/,
      (_m, t, _thread, lv, cls) => `<span class="ts">${t}</span> ${lv === "INFO" ? "" : lv + " "}<span class="ts">${cls}:</span>`)
      .replace(/^\[([^\]]+)\]/, '<span class="ts">[$1]</span>');
    if (/\/(ERROR|FATAL)\]|Exception/.test(l)) return `<span class="err">${h}</span>`;
    if (/\/WARN\]/.test(l)) return `<span class="warn">${h}</span>`;
    if (/joined the game|left the game|<[^>]+>/.test(l)) return `<span class="chat">${h}</span>`;
    return h;
  }).join("\n") || '<span class="ts">Sin líneas.</span>';
  if (atBottom || box.dataset.first !== "1") { box.scrollTop = box.scrollHeight; box.dataset.first = "1"; }
}

// ------------------------------------------------------------------ ajustes
const MC_PROP_INFO = {
  "online-mode": "Comprueba que la cuenta es oficial de Mojang/Microsoft",
  "white-list": "Solo entran los de la lista blanca", "enforce-whitelist": "Expulsa a quien no esté en la lista al activarla",
  "pvp": "Daño entre jugadores", "difficulty": "Dificultad", "gamemode": "Modo de juego por defecto", "max-players": "Máximo de jugadores",
  "view-distance": "Distancia de chunks enviada", "simulation-distance": "Distancia en la que el mundo funciona",
  "spawn-protection": "Radio protegido alrededor del spawn", "motd": "Mensaje en la lista de servidores", "level-seed": "Semilla",
  "enable-rcon": "Control remoto (lo usa el panel)", "hardcore": "Modo extremo",
};

function mcSettings() {
  const d = mc.data, p = d.properties;
  const q = mc.propFilter.toLowerCase();
  const keys = Object.keys(p).sort().filter((k) => match(q, k, p[k], MC_PROP_INFO[k] || ""));
  const path = `${d.data_dir}/server.properties`;
  $("#mcBody").innerHTML = `
    <div class="toolbar">
      <label class="search">${icon("search")}<input type="search" id="mcPropFilter" placeholder="Buscar ajuste…" value="${esc(mc.propFilter)}"></label>
      <span class="grow"></span>
      ${can("files") ? `<button class="btn sm" id="mcEditProps">${icon("edit")} Editar server.properties</button>` : ""}
      ${can("files") && d.compose_file ? `<button class="btn sm ghost" id="mcEditCompose">${icon("file")} Editar compose</button>` : ""}
    </div>
    <div class="notice">${icon("cube")}<div>Los cambios en <code>server.properties</code> se aplican al reiniciar el servidor.
      Con la imagen de itzg, algunas variables del compose (<code>MEMORY</code>, <code>VERSION</code>, <code>NEOFORGE_VERSION</code>…) mandan sobre este archivo:
      cámbialas en el compose y recrea el contenedor.</div></div>
    <div class="card table-wrap"><table class="tbl"><thead><tr><th>Ajuste</th><th>Valor</th><th class="hide-sm">Qué es</th></tr></thead><tbody>
      ${keys.map((k) => `<tr><td class="mono">${esc(k)}</td><td class="mono">${p[k] === "true" ? '<span class="tag ok">true</span>' : p[k] === "false" ? '<span class="tag">false</span>' : esc(p[k]) || dash}</td><td class="hide-sm dim">${esc(MC_PROP_INFO[k] || "")}</td></tr>`).join("") || `<tr><td colspan="3" class="empty">Sin resultados</td></tr>`}
    </tbody></table></div>`;
  $("#mcPropFilter").oninput = (e) => { mc.propFilter = e.target.value; const pos = e.target.selectionStart; mcSettings(); const f = $("#mcPropFilter"); f.focus(); f.setSelectionRange(pos, pos); };
  if ($("#mcEditProps")) $("#mcEditProps").onclick = () => openEditor(path);
  if ($("#mcEditCompose")) $("#mcEditCompose").onclick = () => openEditor(d.compose_file);
}

// ----------------------------------------------------------------- acciones
const MC_DONE = { say: "Mensaje enviado", save: "Mundo guardado", time: "Hora cambiada", weather: "Clima cambiado", difficulty: "Dificultad cambiada",
  whitelist_on: "Lista blanca activada", whitelist_off: "Lista blanca desactivada", kick: "Expulsado", ban: "Baneado", pardon: "Perdonado",
  op: "Ahora es operador", deop: "Ya no es operador", whitelist_add: "Añadido a la lista blanca", whitelist_remove: "Quitado de la lista blanca",
  heal: "Curado", feed: "Alimentado", gamemode: "Modo cambiado" };

async function mcCmd(action, { player, value } = {}) {
  const r = await act(MC_DONE[action] || action, () => apiX("mc/cmd", { method: "POST", body: { name: mc.server, action, player, value } }));
  if (r?.output && !/^(Saved|Set|Changed|Made|Kicked|Banned|Unbanned|Added|Removed|Applied|Whitelist is now)/i.test(r.output)) toast(r.output);
  setTimeout(mcLoad, 600);
  return r;
}

async function mcPower(op) {
  const c = { stop: ["Parar el servidor", true, "Se guarda el mundo y se para el contenedor. Los jugadores conectados saldrán."],
    restart: ["Reiniciar el servidor", false, "Se guarda el mundo y se reinicia. Con muchos mods tarda un par de minutos en volver."] }[op];
  if (c && !(await dialog({ title: c[0], body: `<p>${c[2]}</p>`, ok: c[0].split(" ")[0], danger: c[1] }))) return;
  toast(op === "start" ? "Iniciando…" : op === "stop" ? "Guardando y parando…" : "Guardando y reiniciando…");
  if (await act({ start: "Servidor iniciado", stop: "Servidor parado", restart: "Servidor reiniciado" }[op], () => apiX("mc/power", { method: "POST", body: { name: mc.server, op } }))) {
    if (op !== "stop") mc.restartNeeded = false;
    LOADERS.minecraft();
  }
}

$("#view").addEventListener("click", async (e) => {
  if (state.sec !== "minecraft") return;
  const t = e.target.closest("[data-mc]");
  if (t) {
    const a = t.dataset.mc;
    if (a === "start" || a === "stop" || a === "restart") return mcPower(a);
    if (a === "say") {
      const msg = await dialog({ title: "Anunciar en el chat", body: "<p>Lo verán todos los jugadores conectados.</p>", ok: "Enviar", input: { placeholder: "Mensaje…" } });
      if (msg) mcCmd("say", { value: msg });
      return;
    }
    if (a === "ban-new") {
      const p = await dialog({ title: "Banear jugador", body: "<p>Nombre exacto del jugador.</p>", ok: "Banear", danger: true, input: { placeholder: "Nombre" } });
      if (p) mcCmd("ban", { player: p });
      return;
    }
    if (a === "pardon") return mcCmd("pardon", { player: t.dataset.p });
    return mcCmd(a, { value: t.dataset.v });
  }
  const m = e.target.closest("[data-mc-mod]");
  if (m) {
    const on = m.dataset.on === "1";
    m.disabled = true;
    const r = await act(on ? "Mod activado" : "Mod desactivado", () => apiX("mc/mod-toggle", { method: "POST", body: { name: mc.server, file: m.dataset.mcMod, enabled: on } }));
    if (r) {
      const mod = mc.mods.find((x) => x.file === m.dataset.mcMod);
      if (mod) { mod.file = r.file || mod.file; mod.enabled = on; }
      mc.restartNeeded = true;
    }
    mcMods();
  }
});

$("#drawer").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-mcp]");
  if (!b || state.drawer?.type !== "mcplayer") return;
  const key = state.drawer.key;
  const base = mc.data?.players.find((x) => (x.uuid || "name:" + x.name) === key) || {};
  const player = base.name || mc.player[key]?.name;
  const a = b.dataset.mcp;
  let value;
  if (a === "kick" || a === "ban") {
    value = await dialog({ title: `${a === "ban" ? "Banear" : "Expulsar"} a ${player}`, body: `<p>${a === "ban" ? "No podrá volver a entrar hasta que lo perdones." : "Podrá volver a entrar."} Motivo:</p>`,
      ok: a === "ban" ? "Banear" : "Expulsar", danger: true, input: { value: a === "ban" ? "Baneado por un administrador" : "Expulsado por un administrador" } });
    if (value === null) return;
  }
  if (a === "op" && !(await dialog({ title: `Hacer operador a ${player}`, body: "<p>Podrá usar todos los comandos del juego (dar objetos, cambiar el mundo, banear…).</p>", ok: "Hacer op" }))) return;
  await mcCmd(a, { player, value: value || undefined });
  delete mc.player[key];
  setTimeout(() => { if (state.drawer?.key === key) { $("#drawerBody").dataset.k = ""; renderDrawer(); } }, 800);
});
$("#drawer").addEventListener("change", async (e) => {
  const s = e.target.closest("[data-mcp-gm]");
  if (!s || state.drawer?.type !== "mcplayer") return;
  const key = state.drawer.key;
  const player = mc.data?.players.find((x) => (x.uuid || "name:" + x.name) === key)?.name;
  await mcCmd("gamemode", { player, value: s.value });
  delete mc.player[key];
  mcLoadPlayer(key);
});
