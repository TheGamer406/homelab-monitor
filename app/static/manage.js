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

// ------------------------------------------------------------ contenedores
const canManage = () => isAdmin() && state.exec?.ok;

function containerActions(i) {
  if (!canManage()) return "";
  const run = i.state === "running", paused = i.state === "paused";
  const b = (op, label, ic, cls = "") => `<button class="btn sm ${cls}" data-cact="${op}">${icon(ic)} ${label}</button>`;
  return `<div class="btn-row" style="margin-bottom:14px">${[
    !run && !paused ? b("start", "Iniciar", "play", "ok") : "",
    run || paused ? b("restart", "Reiniciar", "restart") : "",
    run ? b("pause", "Pausar", "pause") : "",
    paused ? b("unpause", "Reanudar", "play", "ok") : "",
    run || paused ? b("stop", "Parar", "stop", "danger") : "",
  ].join("")}</div>`;
}

const CONFIRM_OPS = {
  stop: ["Parar contenedor", "danger", "Lo que sirva este contenedor dejará de funcionar hasta que lo inicies de nuevo."],
  restart: ["Reiniciar contenedor", "", "Estará unos segundos sin responder."],
  pause: ["Pausar contenedor", "", "Sus procesos se congelan (sigue ocupando memoria)."],
};
const OP_LABEL = { start: "Iniciado", stop: "Parado", restart: "Reiniciado", pause: "Pausado", unpause: "Reanudado" };

async function containerOp(name, op) {
  const c = CONFIRM_OPS[op];
  if (c && !(await dialog({ title: `${c[0]}: ${name}`, body: `<p>${c[2]}</p>`, ok: c[0].split(" ")[0], danger: c[1] === "danger" }))) return;
  $$("[data-cact]").forEach((b) => (b.disabled = true));
  await act(`${OP_LABEL[op]} ${name}`, () => apiX("docker/action", { method: "POST", body: { name, op } }));
  await refreshNode(true);
  $("#drawerBody").dataset.k = "";  // vuelve a pintar los botones con el estado nuevo
  renderDrawer();
}

const _containerDrawer = DRAWERS.container;
DRAWERS.container = (s, key) => {
  const r = _containerDrawer(s, key);
  if (!r) return r;
  const i = s.containers.items.find((x) => x.name === key);
  const tab = state.drawer?.tab || "info";
  const tabs = `<div class="tabs"><button data-dtab="info" class="${tab === "info" ? "on" : ""}">Detalles</button><button data-dtab="logs" class="${tab === "logs" ? "on" : ""}">${icon("logs").replace("<svg", '<svg width="13" height="13" style="vertical-align:-2px"')} Logs</button></div>`;
  if (tab !== "logs") return { ...r, body: containerActions(i) + tabs + r.body };
  return {
    title: r.title,
    body: containerActions(i) + tabs + (canManage() ? `
      <div class="toolbar">
        <label class="search" style="flex:1">${icon("search")}<input type="search" id="logFilter" placeholder="Filtrar líneas…" value="${esc(logsState.filter)}" style="width:100%"></label>
        <select class="input" id="logTail" style="width:auto">${[200, 1000, 5000].map((n) => `<option ${n === logsState.tail ? "selected" : ""}>${n}</option>`).join("")}</select>
        <button class="btn sm ${logsState.auto ? "ok" : ""}" id="logAuto" title="Actualizar cada 4 s">${icon("refresh")} ${logsState.auto ? "En vivo" : "Pausado"}</button>
      </div>
      <div class="logbox" id="logBox">Cargando…</div>
      <div class="btn-row" style="margin-top:10px"><button class="btn sm ghost" id="logCopy">Copiar</button><button class="btn sm ghost" id="logDown">Descargar .log</button></div>`
      : manageBlocked()),
    after: () => canManage() && startLogs(key),
  };
};

const logsState = { tail: 200, auto: true, filter: "", text: "", timer: null };

function renderLogs() {
  const box = $("#logBox");
  if (!box) return;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  const q = logsState.filter.toLowerCase();
  let lines = logsState.text.split("\n");
  if (q) lines = lines.filter((l) => l.toLowerCase().includes(q));
  box.innerHTML = lines.map((l) => {
    const m = l.match(/^(\d{4}-\d\d-\d\dT[\d:]+)\.\d+Z? (.*)$/);
    let body = esc(m ? m[2] : l);
    if (q) body = body.replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), (x) => `<mark>${x}</mark>`);
    const err = /\b(error|fatal|panic|exception|traceback)\b/i.test(l) ? ' class="err"' : "";
    return `<span${err}>${m ? `<span class="ts">${esc(m[1].replace("T", " "))}</span> ` : ""}${body}</span>`;
  }).join("\n") || '<span class="ts">Sin líneas.</span>';
  if (atBottom || !box.dataset.loaded) box.scrollTop = box.scrollHeight;
  box.dataset.loaded = "1";
}

async function fetchLogs(name) {
  try {
    logsState.text = await apiX(`docker/logs?name=${enc(name)}&tail=${logsState.tail}`);
  } catch (e) { logsState.text = `Error: ${e.message}`; }
  renderLogs();
}

function startLogs(name) {
  clearInterval(logsState.timer);
  fetchLogs(name);
  const same = () => state.drawer?.type === "container" && state.drawer.key === name && state.drawer.tab === "logs";
  logsState.timer = setInterval(() => {
    if (!same()) { clearInterval(logsState.timer); return; }
    if (logsState.auto && !document.hidden) fetchLogs(name);
  }, 4000);
  $("#logFilter").oninput = (e) => { logsState.filter = e.target.value; renderLogs(); };
  $("#logTail").onchange = (e) => { logsState.tail = +e.target.value; fetchLogs(name); };
  $("#logAuto").onclick = (e) => {
    logsState.auto = !logsState.auto;
    e.currentTarget.classList.toggle("ok", logsState.auto);
    e.currentTarget.innerHTML = `${icon("refresh")} ${logsState.auto ? "En vivo" : "Pausado"}`;
  };
  $("#logCopy").onclick = () => copyText(logsState.text);
  $("#logDown").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([logsState.text], { type: "text/plain" }));
    a.download = `${name}.log`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
}

$("#drawer").addEventListener("click", (e) => {
  const t = e.target.closest("[data-dtab]");
  if (t && state.drawer) {
    state.drawer.tab = t.dataset.dtab;
    state.drawer.frozen = t.dataset.dtab === "logs";
    renderDrawer();
    return;
  }
  const b = e.target.closest("[data-cact]");
  if (b && state.drawer?.type === "container") containerOp(state.drawer.key, b.dataset.cact);
});

// ---------------------------------------------------------------- archivos
const files = { data: null, roots: [], filter: "", uploads: [] };
const filesHref = (p) => href("files", p);

Object.assign(SHELLS, {
  files: () => `
    <div class="page-head"><div><h1>Archivos</h1><p id="fsSum">Sube, descarga y organiza archivos de las carpetas permitidas.</p></div>
      <div class="btn-row" id="fsActions"></div></div>
    <div id="fsBody"></div>`,
});

LOADERS.files = async () => {
  const blocked = manageBlocked();
  if (blocked) { $("#fsBody").innerHTML = blocked; return; }
  let path = parseHash().ref;
  try {
    if (!files.roots.length || files.node !== state.nodeId) {
      files.roots = (await apiX("files/roots")).roots;
      files.node = state.nodeId;
    }
    if (!files.roots.length) {
      $("#fsBody").innerHTML = `<div class="notice warn">${icon("folder")}<div><b>No hay carpetas configuradas.</b> Define <code>FILE_ROOTS</code> en el <code>.env</code> (p. ej. <code>FILE_ROOTS=/home,/srv</code>) y reinicia el ejecutor.</div></div>`;
      return;
    }
    if (!path) path = files.roots[0];
    files.data = await apiX(`files/list?path=${enc(path)}`);
  } catch (e) {
    $("#fsBody").innerHTML = `<div class="notice crit">${icon("warn")}<div><b>No se pudo abrir ${esc(path || "")}</b><br>${esc(e.message)}<br><br><a class="link" href="${filesHref(files.roots[0] || "")}">Volver al inicio</a></div></div>`;
    return;
  }
  renderFiles();
};

function renderFiles() {
  const d = files.data;
  const rel = d.path.slice(d.root.length).split("/").filter(Boolean);
  let acc = d.root;
  const crumbs = [`<a href="${filesHref(d.root)}">${icon("folder", "ficon dir").replace('class="', 'style="margin-right:4px" class="')}${esc(d.root)}</a>`]
    .concat(rel.map((p) => { acc += "/" + p; return `<span class="sep">/</span><a href="${filesHref(acc)}">${esc(p)}</a>`; }));
  $("#fsSum").innerHTML = `${d.entries.length} elementos · ${fmtBytes(d.free)} libres de ${fmtBytes(d.total)}`;
  $("#fsActions").innerHTML = `
    <button class="btn" id="fsMkdir">${icon("plus")} Carpeta</button>
    <label class="btn primary" style="cursor:pointer">${icon("upload")} Subir<input type="file" id="fsUpload" multiple hidden></label>`;
  const q = files.filter.toLowerCase();
  const items = d.entries.filter((e) => !q || e.name.toLowerCase().includes(q));
  $("#fsBody").innerHTML = `
    <div class="toolbar">
      ${files.roots.length > 1 ? seg("fsRoot", files.roots.map((r) => [r, esc(r)]), d.root) : ""}
      <div class="crumbs-path">${crumbs.join("")}</div>
      <span class="grow"></span>
      <label class="search">${icon("search")}<input type="search" id="fsFilter" placeholder="Filtrar en esta carpeta…" value="${esc(files.filter)}"></label>
    </div>
    <div class="uploads" id="fsUploads"></div>
    <div class="card table-wrap drop" id="fsDrop"><table class="tbl"><thead><tr><th>Nombre</th><th class="num">Tamaño</th><th class="num hide-sm">Modificado</th><th class="hide-sm">Dueño</th><th class="hide-sm">Permisos</th><th></th></tr></thead><tbody>
      ${d.parent ? `<tr data-fs-dir="${esc(d.parent)}" style="cursor:pointer"><td colspan="6">${icon("up", "ficon")}<span class="muted">..</span></td></tr>` : ""}
      ${items.map((e) => {
        const p = (d.path === "/" ? "" : d.path) + "/" + e.name;
        const isDir = e.type === "dir";
        return `<tr ${isDir ? `data-fs-dir="${esc(p)}"` : `data-fs-file="${esc(p)}"`} style="cursor:pointer">
          <td><span class="name">${icon(isDir ? "folder" : "file", "ficon" + (isDir ? " dir" : ""))}${esc(e.name)}</span>${e.link ? ` <span class="tag ${e.outside ? "warn" : ""}" title="${e.outside ? "Apunta fuera de las carpetas permitidas: no se puede abrir" : "Enlace simbólico"}">enlace${e.outside ? " externo" : ""}</span>` : ""}</td>
          <td class="num dim">${e.size != null ? fmtBytes(e.size) : ""}</td>
          <td class="num dim hide-sm">${e.mtime ? esc(fmtWhen(e.mtime)) : ""}</td>
          <td class="dim hide-sm">${esc(e.owner || "")}${e.group && e.group !== e.owner ? `:${esc(e.group)}` : ""}</td>
          <td class="mono dim hide-sm" style="font-size:12px">${esc(e.mode || "")}</td>
          <td><div class="row-actions">
            ${!isDir ? `<a class="btn sm ghost icon-only" title="Descargar" href="/api/nodes/${enc(state.nodeId)}/x/files/download?path=${enc(p)}" download>${icon("download")}</a>` : ""}
            <button class="btn sm ghost icon-only" title="Renombrar" data-fs-rename="${esc(p)}">${icon("edit")}</button>
            <button class="btn sm ghost icon-only" title="Borrar" data-fs-del="${esc(p)}" data-fs-isdir="${isDir ? 1 : 0}">${icon("trash")}</button>
          </div></td></tr>`;
      }).join("") || `<tr><td colspan="6" class="empty">${q ? "Nada coincide con el filtro" : "Carpeta vacía. Arrastra archivos aquí para subirlos."}</td></tr>`}
    </tbody></table></div>`;
  renderUploads();
  bindFiles();
}

function bindFiles() {
  const d = files.data;
  $("#fsFilter").oninput = (e) => { files.filter = e.target.value; const pos = e.target.selectionStart; renderFiles(); const f = $("#fsFilter"); f.focus(); f.setSelectionRange(pos, pos); };
  if ($("#fsRoot")) $("#fsRoot").onclick = (e) => { const b = e.target.closest("button"); if (b) location.hash = filesHref(b.dataset.v); };
  $("#fsUpload").onchange = (e) => { uploadFiles([...e.target.files], d.path); e.target.value = ""; };
  $("#fsMkdir").onclick = async () => {
    const name = await dialog({ title: "Nueva carpeta", body: `<p>Dentro de <code>${esc(d.path)}</code></p>`, ok: "Crear", input: { placeholder: "nombre" } });
    if (name && await act(`Carpeta «${name}» creada`, () => apiX("files/mkdir", { method: "POST", body: { path: d.path, name } }))) LOADERS.files();
  };
  const tbody = $("#fsDrop tbody");
  tbody.onclick = async (e) => {
    const ren = e.target.closest("[data-fs-rename]"), del = e.target.closest("[data-fs-del]");
    if (e.target.closest("a")) return;
    if (ren) {
      const p = ren.dataset.fsRename, old = p.split("/").pop();
      const name = await dialog({ title: "Renombrar", ok: "Renombrar", input: { value: old, selectBase: true } });
      if (name && name !== old && await act("Renombrado", () => apiX("files/rename", { method: "POST", body: { path: p, name } }))) LOADERS.files();
      return;
    }
    if (del) {
      const p = del.dataset.fsDel, isDir = del.dataset.fsIsdir === "1";
      const ok = await dialog({ title: `¿Borrar ${isDir ? "la carpeta" : "el archivo"}?`, danger: true, ok: "Borrar",
        body: `<p><code>${esc(p)}</code></p>${isDir ? "<p><b>Se borrará con todo su contenido.</b> No hay papelera: no se puede deshacer.</p>" : "<p>No hay papelera: no se puede deshacer.</p>"}` });
      if (ok && await act("Borrado", () => apiX("files/delete", { method: "POST", body: { path: p } }))) LOADERS.files();
      return;
    }
    const row = e.target.closest("tr");
    if (row?.dataset.fsDir) { files.filter = ""; location.hash = filesHref(row.dataset.fsDir); }
    else if (row?.dataset.fsFile) {
      const a = document.createElement("a");
      a.href = `/api/nodes/${enc(state.nodeId)}/x/files/download?path=${enc(row.dataset.fsFile)}`;
      a.download = ""; a.click();
    }
  };
  const drop = $("#fsDrop");
  let depth = 0;
  drop.ondragenter = (e) => { if (e.dataTransfer?.types.includes("Files")) { e.preventDefault(); depth++; drop.classList.add("over"); } };
  drop.ondragover = (e) => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); };
  drop.ondragleave = () => { if (--depth <= 0) { depth = 0; drop.classList.remove("over"); } };
  drop.ondrop = (e) => {
    e.preventDefault(); depth = 0; drop.classList.remove("over");
    const list = [...(e.dataTransfer?.files || [])].filter((f) => f.size || f.type);  // las carpetas llegan como "archivos" vacíos sin tipo
    if (list.length) uploadFiles(list, d.path);
    else toast("Solo se pueden soltar archivos (no carpetas)", true);
  };
}

function renderUploads() {
  const box = $("#fsUploads");
  if (!box) return;
  box.innerHTML = files.uploads.map((u) => `<div class="upload-item">${icon(u.state === "error" ? "warn" : "upload", "ficon")}
    <span class="name" title="${esc(u.name)}">${esc(u.name)}</span>${bar(u.pct, 101, 101)}
    <span class="mono dim" style="width:150px;text-align:right">${u.state === "error" ? `<span style="color:var(--crit)">${esc(u.error)}</span>` : u.state === "done" ? "listo" : `${u.pct.toFixed(0)}% · ${fmtBytes(u.size)}`}</span></div>`).join("");
}

async function uploadFiles(list, dir) {
  const node = state.nodeId;
  for (const f of list) {
    const u = { name: f.name, size: f.size, pct: 0, state: "up" };
    files.uploads.push(u);
    renderUploads();
    let overwrite = false;
    for (;;) {
      const res = await xhrUpload(f, dir, overwrite, node, (p) => { u.pct = p; renderUploads(); });
      if (res.status === 409 && !overwrite) {
        if (await dialog({ title: "Ya existe", body: `<p><code>${esc(f.name)}</code> ya existe en esta carpeta. ¿Reemplazarlo?</p>`, ok: "Reemplazar", danger: true })) { overwrite = true; continue; }
        u.state = "error"; u.error = "omitido";
      } else if (res.status >= 300 || res.status === 0) {
        u.state = "error"; u.error = res.detail || `error ${res.status}`;
      } else { u.state = "done"; u.pct = 100; }
      break;
    }
    renderUploads();
  }
  const ok = files.uploads.filter((u) => u.state === "done").length;
  toast(`Subida terminada: ${ok} de ${files.uploads.length}`, ok < files.uploads.length);
  setTimeout(() => { files.uploads = files.uploads.filter((u) => u.state === "up"); renderUploads(); }, 4000);
  if (state.sec === "files" && state.nodeId === node) LOADERS.files();
}

function xhrUpload(file, dir, overwrite, node, onProgress) {
  return new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open("POST", `/api/nodes/${enc(node)}/x/files/upload?dir=${enc(dir)}&name=${enc(file.name)}&overwrite=${overwrite}`);
    x.setRequestHeader("X-Homelab", "1");
    x.setRequestHeader("Content-Type", "application/octet-stream");
    x.upload.onprogress = (e) => e.lengthComputable && onProgress((e.loaded / e.total) * 100);
    x.onload = () => { let detail; try { detail = JSON.parse(x.responseText).detail; } catch { /* */ } resolve({ status: x.status, detail }); };
    x.onerror = () => resolve({ status: 0, detail: "conexión interrumpida" });
    x.send(file);
  });
}

// --------------------------------------------------------------- servicios
const svc = { list: null, detail: {}, filter: "", state: "running", logs: "" };
const svcDot = (x) => (x.active === "failed" ? "crit" : x.active === "active" ? "ok" : x.active === "activating" || x.active === "reloading" ? "warn" : "idle");
const SVC_STATE_ES = { active: "activo", inactive: "inactivo", failed: "falló", activating: "arrancando", deactivating: "parando", reloading: "recargando" };
const SVC_ENABLED_ES = { enabled: "al arrancar", disabled: "manual", static: "estático", masked: "bloqueado", indirect: "indirecto", generated: "generado", "enabled-runtime": "esta sesión", alias: "alias" };

Object.assign(SHELLS, {
  services: () => `
    <div class="page-head"><div><h1>Servicios</h1><p id="svcSum">Servicios de systemd del servidor.</p></div>
      <button class="btn" id="svcReload">${icon("refresh")} Actualizar</button></div>
    <div id="svcBody"></div>`,
});

LOADERS.services = async () => {
  $("#svcReload").onclick = () => { svc.list = null; LOADERS.services(); };
  const blocked = manageBlocked() || needsHost();
  if (blocked) { $("#svcBody").innerHTML = blocked; return; }
  if (!svc.list || svc.node !== state.nodeId) {
    $("#svcBody").innerHTML = `<div class="empty">Cargando servicios…</div>`;
    try { svc.list = (await apiX("systemd/list")).services; svc.node = state.nodeId; } catch (e) {
      $("#svcBody").innerHTML = `<div class="notice crit">${icon("warn")}<div>${esc(e.message)}</div></div>`; return;
    }
  }
  renderServices();
  const ref = parseHash().ref;
  if (ref) openDrawer("service", ref);
};

function renderServices() {
  const all = svc.list;
  const counts = { running: all.filter((x) => x.active === "active").length, failed: all.filter((x) => x.active === "failed").length,
    enabled: all.filter((x) => x.enabled === "enabled").length, all: all.length };
  $("#svcSum").textContent = `${counts.running} activos · ${counts.failed} con fallo · ${counts.all} en total`;
  const q = svc.filter.toLowerCase();
  let items = all.filter((x) => svc.state === "all" || (svc.state === "running" ? x.active === "active" : svc.state === "failed" ? x.active === "failed" : x.enabled === "enabled"));
  items = items.filter((x) => match(q, x.unit, x.description));
  $("#svcBody").innerHTML = `
    ${counts.failed ? `<div class="notice crit">${icon("warn")}<div><b>${counts.failed} servicio${counts.failed > 1 ? "s" : ""} con fallo:</b> ${all.filter((x) => x.active === "failed").map((x) => `<span class="link" data-open="service:${esc(x.unit)}">${esc(x.unit.replace(/\.service$/, ""))}</span>`).join(", ")}</div></div>` : ""}
    <div class="toolbar">
      <label class="search">${icon("search")}<input type="search" id="svcFilter" placeholder="Nombre o descripción…" value="${esc(svc.filter)}"></label>
      ${seg("svcState", [["running", `Activos<span class="n">${counts.running}</span>`], ["failed", `Con fallo<span class="n">${counts.failed}</span>`], ["enabled", `Al arrancar<span class="n">${counts.enabled}</span>`], ["all", `Todos<span class="n">${counts.all}</span>`]], svc.state)}
    </div>
    <div class="card table-wrap"><table class="tbl"><thead><tr><th>Servicio</th><th>Estado</th><th class="hide-sm">Inicio</th><th class="hide-sm">Descripción</th><th class="chev"></th></tr></thead><tbody>
    ${items.map((x) => `<tr data-open="service:${esc(x.unit)}">
      <td><span class="name">${esc(x.unit.replace(/\.service$/, ""))}</span>${x.protected ? ` <span class="tag" title="${x.protected === "all" ? "Protegido: no se puede tocar desde el panel" : "Se puede reiniciar pero no parar"}">${icon("shield").replace("<svg", '<svg width="11" height="11" style="vertical-align:-1px"')}</span>` : ""}</td>
      <td><span class="state"><span class="dot ${svcDot(x)}"></span>${esc(SVC_STATE_ES[x.active] || x.active)} <span class="dim">· ${esc(x.sub)}</span></span></td>
      <td class="hide-sm dim">${esc(SVC_ENABLED_ES[x.enabled] || x.enabled || "—")}</td>
      <td class="hide-sm muted trunc" style="max-width:380px">${esc(x.description)}</td>
      <td class="chev">${icon("chev").replace("<svg", '<svg width="14" height="14"')}</td></tr>`).join("") || `<tr><td colspan="5" class="empty">Sin resultados</td></tr>`}
    </tbody></table></div>`;
  $("#svcFilter").oninput = (e) => { svc.filter = e.target.value; const pos = e.target.selectionStart; renderServices(); const f = $("#svcFilter"); f.focus(); f.setSelectionRange(pos, pos); };
  $("#svcState").onclick = (e) => { const b = e.target.closest("button"); if (b) { svc.state = b.dataset.v; renderServices(); } };
}

DRAWERS.service = (_s, key) => {
  const x = svc.list?.find((u) => u.unit === key) || { unit: key, active: "?", sub: "", description: "" };
  const d = svc.detail[key];
  const tab = state.drawer?.tab || "info";
  const p = x.protected;
  const b = (op, label, ic, cls = "", dis = false) => `<button class="btn sm ${cls}" data-sact="${op}" ${dis ? "disabled" : ""}>${icon(ic)} ${label}</button>`;
  const on = x.active === "active";
  const actions = p === "all"
    ? `<div class="notice">${icon("shield")}<div>Servicio protegido: tocarlo desde aquí podría dejarte sin acceso al servidor o al panel.</div></div>`
    : `<div class="btn-row" style="margin-bottom:14px">
        ${!on ? b("start", "Iniciar", "play", "ok") : ""}${b("restart", "Reiniciar", "restart")}
        ${on ? b("stop", "Parar", "stop", "danger", p === "stop") : ""}
        ${x.enabled === "enabled" ? b("disable", "Quitar del arranque", "pause", "", p === "stop") : x.enabled === "disabled" ? b("enable", "Iniciar al arrancar", "play") : ""}
      </div>${p === "stop" ? `<p class="dim" style="font-size:12px;margin:-6px 0 12px">Este servicio no se puede parar desde el panel para que no pierdas el acceso.</p>` : ""}`;
  const tabs = `<div class="tabs"><button data-dtab="info" class="${tab === "info" ? "on" : ""}">Detalles</button><button data-dtab="logs" class="${tab === "logs" ? "on" : ""}">Logs (journal)</button></div>`;
  const title = `<h3><span class="dot ${svcDot(x)}"></span>${esc(x.unit.replace(/\.service$/, ""))}</h3><div class="sub">${esc(x.description)}</div>`;
  if (tab === "logs") {
    return { title, body: actions + tabs + `<div class="toolbar"><button class="btn sm" id="svcLogsReload">${icon("refresh")} Actualizar</button><button class="btn sm ghost" id="svcLogsCopy">Copiar</button></div><div class="logbox" id="svcLogBox">Cargando…</div>`,
      after: () => loadServiceLogs(key) };
  }
  const mem = d?.MemoryCurrent && /^\d+$/.test(d.MemoryCurrent) ? fmtBytes(+d.MemoryCurrent) : "—";
  const cpu = d?.CPUUsageNSec && /^\d+$/.test(d.CPUUsageNSec) ? fmtDur(+d.CPUUsageNSec / 1e9) : "—";
  return { title, body: actions + tabs + `<div class="card"><dl class="kv">
      <dt>Estado</dt><dd>${esc(SVC_STATE_ES[x.active] || x.active)} · ${esc(x.sub)}</dd>
      <dt>Al arrancar</dt><dd>${esc(SVC_ENABLED_ES[x.enabled] || x.enabled || "—")}</dd>
      <dt>PID</dt><dd>${d?.MainPID && d.MainPID !== "0" ? esc(d.MainPID) : "—"}</dd>
      <dt>Desde</dt><dd>${esc(d?.ActiveEnterTimestamp || "—")}</dd>
      <dt>Memoria</dt><dd>${mem}</dd><dt>Tiempo de CPU</dt><dd>${cpu}</dd>
      <dt>Reinicios</dt><dd>${esc(d?.NRestarts || "—")}</dd>
      <dt>Usuario</dt><dd>${esc(d?.User || "root")}</dd>
      <dt>Archivo</dt><dd>${d?.FragmentPath ? copy(d.FragmentPath) : "—"}</dd>
    </dl></div>
    <div class="card"><div class="card-title">Comandos útiles</div>
      <div class="row"><span>Estado</span>${copy(`systemctl status ${x.unit}`)}</div>
      <div class="row"><span>Logs</span>${copy(`journalctl -u ${x.unit} -f`)}</div></div>`,
    after: () => { if (!d) loadServiceDetail(key); } };
};

async function loadServiceDetail(unit) {
  try { svc.detail[unit] = await apiX(`systemd/status?unit=${enc(unit)}`); } catch { svc.detail[unit] = {}; }
  if (state.drawer?.type === "service" && state.drawer.key === unit) renderDrawer();
}

async function loadServiceLogs(unit) {
  const box = $("#svcLogBox");
  let text;
  try { text = await apiX(`systemd/logs?unit=${enc(unit)}&lines=400`); } catch (e) { text = `Error: ${e.message}`; }
  svc.logs = text;
  if (!box) return;
  box.innerHTML = esc(text).split("\n").map((l) => /\b(error|failed|fatal|denied)\b/i.test(l) ? `<span class="err">${l}</span>` : l).join("\n") || '<span class="ts">Sin entradas.</span>';
  box.scrollTop = box.scrollHeight;
  $("#svcLogsReload").onclick = () => loadServiceLogs(unit);
  $("#svcLogsCopy").onclick = () => copyText(svc.logs);
}

const SVC_CONFIRM = {
  stop: ["Parar", true, "El servicio dejará de funcionar hasta que lo inicies o reinicies el servidor."],
  restart: ["Reiniciar", false, "Estará unos segundos sin responder."],
  disable: ["Quitar del arranque", true, "Seguirá funcionando ahora, pero no arrancará al reiniciar el servidor."],
};
const SVC_DONE = { start: "Iniciado", stop: "Parado", restart: "Reiniciado", enable: "Activado al arrancar", disable: "Quitado del arranque" };

$("#drawer").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-sact]");
  if (!b || state.drawer?.type !== "service") return;
  const unit = state.drawer.key, op = b.dataset.sact, c = SVC_CONFIRM[op];
  if (c && !(await dialog({ title: `${c[0]} ${unit.replace(/\.service$/, "")}`, body: `<p>${c[2]}</p>`, ok: c[0], danger: c[1] }))) return;
  $$("[data-sact]").forEach((x) => (x.disabled = true));
  await act(`${SVC_DONE[op]}: ${unit}`, () => apiX("systemd/action", { method: "POST", body: { unit, op } }));
  try { svc.list = (await apiX("systemd/list")).services; } catch { /* */ }
  delete svc.detail[unit];
  if (state.sec === "services") renderServices();
  $("#drawerBody").dataset.k = "";
  renderDrawer();
});
