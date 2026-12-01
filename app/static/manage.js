"use strict";
// Gestión del homelab: acciones sobre contenedores, archivos, servicios y firewall.
// Todo pasa por /api/nodes/{nodo}/x/... -> el hub comprueba que eres admin, lo registra
// y lo reenvía al ejecutor del nodo.

// ------------------------------------------------------------ utilidades
async function apiX(path, { method = "GET", body, raw, nodeId = state.nodeId } = {}) {
  const headers = { "X-Homelab": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const r = await fetch(`/api/nodes/${enc(nodeId)}/x/${path}`, {
    method, headers, cache: "no-store",
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const ct = r.headers.get("content-type") || "";
  const data = ct.includes("json") ? await r.json().catch(() => ({})) : await r.text();
  if (!r.ok) throw new Error((data && data.detail) || (typeof data === "string" && data) || `Error ${r.status}`);
  return data;
}

// Ejecuta una acción mostrando el resultado. Devuelve el resultado o null si falló.
async function act(label, fn) {
  try {
    const r = await fn();
    toast(`✓ ${label}`);
    return r ?? true;
  } catch (e) {
    toast(`✗ ${label}: ${e.message}`, true);
    return null;
  }
}

// Diálogo de confirmación. Con `input` pide un texto y lo devuelve (o null si se cancela).
function dialog({ title, body = "", ok = "Aceptar", danger = false, input = null }) {
  return new Promise((resolve) => {
    const m = $("#modal");
    $("#modalTitle").textContent = title;
    $("#modalBody").innerHTML = body + (input ? `<input class="input" id="modalInput" value="${esc(input.value || "")}" placeholder="${esc(input.placeholder || "")}" autocomplete="off" spellcheck="false">` : "");
    const okB = $("#modalOk");
    okB.textContent = ok;
    okB.className = "btn " + (danger ? "danger" : "primary");
    m.hidden = false;
    const inp = $("#modalInput");
    if (inp) {
      inp.focus();
      const dot = (input.value || "").lastIndexOf(".");
      inp.setSelectionRange(0, input.selectBase && dot > 0 ? dot : inp.value.length);
    } else okB.focus();
    const value = () => (inp ? inp.value.trim() || null : true);
    const done = (v) => { m.hidden = true; document.removeEventListener("keydown", key, true); resolve(v); };
    const key = (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(null); }
      else if (e.key === "Enter" && inp) { e.preventDefault(); e.stopPropagation(); done(value()); }
    };
    document.addEventListener("keydown", key, true);
    $("#modalCancel").onclick = () => done(null);
    okB.onclick = () => done(value());
    m.onmousedown = (e) => { if (e.target === m) done(null); };
  });
}

// Aviso cuando la gestión no está disponible (no admin o ejecutor apagado).
function manageBlocked() {
  if (!isAdmin()) {
    return `<div class="notice warn">${icon("shield")}<div><b>Solo lectura.</b> Tu usuario${state.me?.login ? ` (<code>${esc(state.me.login)}</code>)` : ""} no tiene permiso de gestión.
      Los administradores se definen con <code>ADMINS</code> en el <code>.env</code> (por defecto, el dueño del nodo en Tailscale).</div></div>`;
  }
  if (!state.exec) return `<div class="empty">Comprobando el ejecutor…</div>`;
  if (!state.exec.ok) {
    return `<div class="notice warn">${icon("warn")}<div><b>La gestión no está activa en este nodo.</b><br>
      ${esc(state.exec.error || "")}<br><br>
      El ejecutor es un contenedor privilegiado que solo arranca si lo pides. En la carpeta del proyecto:<br>
      <code>docker compose --profile manage up -d --build</code></div></div>`;
  }
  return "";
}
const needsHost = () => state.exec?.ok && !state.exec.host
  ? `<div class="notice crit">${icon("warn")}<div><b>El ejecutor no puede entrar al host.</b> Revisa que tenga <code>privileged: true</code> y <code>pid: host</code>.</div></div>` : "";

const fmtWhen = (t) => {
  const d = new Date(t * 1000), now = new Date();
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString() : d.toLocaleString();
};

// ----------------------------------------------------------------- registro
Object.assign(SHELLS, {
  audit: () => `
    <div class="page-head"><div><h1>Registro</h1><p>Cada acción de gestión: quién, qué, en qué nodo y si salió bien.</p></div>
      <button class="btn" id="auditReload">${icon("refresh")} Actualizar</button></div>
    <div id="auditBody"></div>`,
});

LOADERS.audit = async () => {
  $("#auditReload").onclick = LOADERS.audit;
  if (!isAdmin()) { $("#auditBody").innerHTML = manageBlocked(); return; }
  let rows;
  try { rows = await api("/api/audit?limit=500"); } catch (e) { $("#auditBody").innerHTML = `<div class="notice crit">${icon("warn")}<div>${esc(e.message)}</div></div>`; return; }
  const nodeName = (id) => state.nodes.find((n) => n.id === id)?.name || id;
  const fmtParams = (p) => Object.entries(p || {}).map(([k, v]) => `<span class="tag">${esc(k)}=${esc(typeof v === "object" ? JSON.stringify(v) : v).slice(0, 80)}</span>`).join("");
  $("#auditBody").innerHTML = `<div class="card table-wrap"><table class="tbl"><thead><tr><th>Cuándo</th><th>Quién</th><th>Nodo</th><th>Acción</th><th class="hide-sm">Detalles</th><th>Resultado</th></tr></thead><tbody>${
    rows.map((r) => `<tr>
      <td class="mono dim" style="white-space:nowrap">${esc(fmtWhen(r.t))}</td>
      <td>${esc(r.actor)}</td><td class="muted">${esc(nodeName(r.node))}</td>
      <td class="mono">${esc(r.action)}</td>
      <td class="hide-sm">${fmtParams(r.params)}</td>
      <td>${r.ok ? '<span class="tag ok">ok</span>' : `<span class="tag warn" title="${esc(r.detail || "")}">error ${r.status}</span> <span class="dim" style="font-size:12px">${esc((r.detail || "").slice(0, 80))}</span>`}</td>
    </tr>`).join("") || `<tr><td colspan="6" class="empty">Todavía no hay acciones registradas.</td></tr>`
  }</tbody></table></div>`;
};

// El buscador global también lleva a las páginas de gestión
const _paletteItems = paletteItems;
paletteItems = function () {
  const items = _paletteItems();
  if (isAdmin()) {
    const nid = state.nodeId || state.nodes[0]?.id || "local";
    items.splice(SECTIONS.length, 0, ...MANAGE.map((x) => ({ g: "Gestión", icon: x.icon, label: x.label, go: `#/n/${enc(nid)}/${x.id}` })));
  }
  return items;
};
