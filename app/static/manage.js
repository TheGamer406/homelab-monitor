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
function dialog({ title, body = "", ok = "Aceptar", danger = false, input = null, wide = false }) {
  return new Promise((resolve) => {
    const m = $("#modal");
    $("#modal .modal").classList.toggle("wide", wide);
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
function manageBlocked(cap) {
  if (cap && !can(cap)) {
    return `<div class="notice warn">${icon("shield")}<div><b>Sin permiso.</b> Tu usuario${state.me?.login ? ` (<code>${esc(state.me.login)}</code>)` : ""} no puede gestionar esto.
      Los permisos se definen en <code>config/access.yml</code>.</div></div>`;
  }
  if (!state.exec) return `<div class="empty">Comprobando el ejecutor…</div>`;
  if (!state.exec.ok) {
    return `<div class="notice warn">${icon("warn")}<div><b>La gestión no está activa en este nodo.</b><br>
      ${esc(state.exec.error || "")}<br><br>
      El ejecutor es un contenedor privilegiado que solo arranca si lo pides. En la carpeta del proyecto:<br>
      <code>docker compose --profile manage up -d --build</code></div></div>`;
  }
  if (state.exec.outdated) {
    return `<div class="notice warn">${icon("warn")}<div><b>El ejecutor está desactualizado.</b> El panel se actualizó pero el ejecutor sigue con la versión anterior,
      así que algunas funciones (como el editor de archivos) no responden. En la carpeta del proyecto:<br>
      <code>docker compose --profile manage up -d</code></div></div>`;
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
  if (!can("audit")) { $("#auditBody").innerHTML = manageBlocked("audit"); return; }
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
  {
    const nid = state.nodeId || state.nodes[0]?.id || "local";
    items.splice(SECTIONS.length, 0, ...MANAGE.filter((x) => sees(x.id)).map((x) => ({ g: "Gestión", icon: x.icon, label: x.label, go: `#/n/${enc(nid)}/${x.id}` })));
  }
  return items;
};

// ------------------------------------------------------------ contenedores
const canManage = () => can("containers") && state.exec?.ok;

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
      : manageBlocked("containers")),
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
  const blocked = state.exec?.outdated ? "" : manageBlocked("files");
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
    <button class="btn" id="fsNewFile">${icon("file")} Archivo</button>
    <button class="btn" id="fsMkdir">${icon("plus")} Carpeta</button>
    <label class="btn primary" style="cursor:pointer">${icon("upload")} Subir<input type="file" id="fsUpload" multiple hidden></label>`;
  const q = files.filter.toLowerCase();
  const items = d.entries.filter((e) => !q || e.name.toLowerCase().includes(q));
  $("#fsBody").innerHTML = `${state.exec?.outdated ? manageBlocked("files") : ""}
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
            ${!isDir && e.size != null && e.size <= 2 * 1024 * 1024 ? `<button class="btn sm ghost icon-only" title="Editar" data-fs-edit="${esc(p)}">${icon("edit")}</button>` : ""}
            ${!isDir ? `<a class="btn sm ghost icon-only" title="Descargar" href="/api/nodes/${enc(state.nodeId)}/x/files/download?path=${enc(p)}" download>${icon("download")}</a>` : ""}
            <button class="btn sm ghost" title="Renombrar" data-fs-rename="${esc(p)}">Renombrar</button>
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
  $("#fsNewFile").onclick = async () => {
    const name = await dialog({ title: "Nuevo archivo", body: `<p>Dentro de <code>${esc(d.path)}</code></p>`, ok: "Crear y editar", input: { placeholder: "nombre.txt" } });
    if (name) openEditor((d.path === "/" ? "" : d.path) + "/" + name, { create: true });
  };
  $("#fsMkdir").onclick = async () => {
    const name = await dialog({ title: "Nueva carpeta", body: `<p>Dentro de <code>${esc(d.path)}</code></p>`, ok: "Crear", input: { placeholder: "nombre" } });
    if (name && await act(`Carpeta «${name}» creada`, () => apiX("files/mkdir", { method: "POST", body: { path: d.path, name } }))) LOADERS.files();
  };
  const tbody = $("#fsDrop tbody");
  tbody.onclick = async (e) => {
    const ren = e.target.closest("[data-fs-rename]"), del = e.target.closest("[data-fs-del]"), edt = e.target.closest("[data-fs-edit]");
    if (edt) { openEditor(edt.dataset.fsEdit); return; }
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
      const entry = d.entries.find((x) => (d.path === "/" ? "" : d.path) + "/" + x.name === row.dataset.fsFile);
      if (entry && entry.size != null && entry.size <= 2 * 1024 * 1024) openEditor(row.dataset.fsFile);
      else downloadFile(row.dataset.fsFile);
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
  const blocked = manageBlocked("services") || needsHost();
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

// ---------------------------------------------------------------- firewall
const fw = { data: null, filter: "", expo: "exposed" };
const isTsIp = (ip) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) || /^fd7a:115c:a1e0:/i.test(ip);
const EXPO = {
  internet: ["Internet", "internet"], lan: ["Red local", "lan"], tailscale: ["Solo Tailscale", "tailscale"],
  blocked: ["Bloqueado", "blocked"], local: ["Solo local", "local"],
};

// ¿Desde dónde se puede llegar a cada puerto? Cruza puertos en escucha + reglas ufw + Docker.
function exposure(s, f) {
  const ifIps = s.network.interfaces.flatMap((i) => i.ips.map((x) => x.split("/")[0]));
  const publicDirect = !!s.network.public_ip && ifIps.includes(s.network.public_ip);
  const outside = publicDirect ? "internet" : "lan";
  const owners = portOwners(s);
  const dockerUser = (f.docker_user || []).length > 0;
  const rules = (f.rules || []).filter((r) => r.direction === "IN");
  const parse = (to) => {
    let iface = null;
    if (to.includes(" on ")) [to, iface] = to.split(" on ");
    if (/^anywhere/i.test(to)) return { ports: null, proto: null, iface };
    const [spec, proto] = to.split("/");
    const ports = new Set();
    spec.split(",").forEach((it) => {
      const [a, b] = it.split(":").map(Number);
      if (b) for (let p = a; p <= b && p - a < 70000; p++) ports.add(p); else if (a) ports.add(a);
    });
    return { ports, proto: proto || null, iface };
  };
  const rulesFor = (port, proto) => rules.filter((r) => {
    const p = parse(r.to);
    return (!p.ports || p.ports.has(port)) && (!p.proto || p.proto === proto);
  }).map((r) => ({ ...r, iface: parse(r.to).iface }));

  return (s.network.listening || []).map((p) => {
    const ctr = owners[`${p.proto}:${p.port}`];
    const docker = !!ctr || p.process === "docker-proxy";
    const base = { ...p, service: ctr || p.process || "?", docker, ctr };
    if (p.scope === "local") return { ...base, level: "local", why: "Escucha solo en 127.0.0.1" };
    if (p.addrs.every(isTsIp)) return { ...base, level: "tailscale", why: "Escucha solo en la IP de Tailscale" };
    if (docker) {
      return { ...base, level: outside, why: `Publicado por Docker: se salta ufw${dockerUser ? " (hay reglas en DOCKER-USER, revísalas)" : ""}`, fixDocker: true };
    }
    if (!f.active) return { ...base, level: outside, why: "ufw está desactivado" };
    const rs = rulesFor(p.port, p.proto);
    const allowAll = rs.find((r) => r.action !== "DENY" && r.action !== "REJECT" && /^anywhere/i.test(r.from) && r.iface !== "tailscale0");
    const deny = rs.find((r) => (r.action === "DENY" || r.action === "REJECT") && /^anywhere/i.test(r.from) && !r.iface);
    const allowSome = rs.find((r) => r.action !== "DENY" && r.action !== "REJECT" && !/^anywhere/i.test(r.from));
    const allowTs = rs.find((r) => r.action !== "DENY" && r.iface === "tailscale0");
    const defIn = f.defaults?.incoming || "deny";
    // ufw evalúa en orden: la primera regla que coincide gana
    const first = rs[0];
    if (first && first === deny) return { ...base, level: allowTs ? "tailscale" : "blocked", why: `Regla #${first.num} lo deniega`, rule: first };
    if (allowAll) return { ...base, level: outside, why: `Regla #${allowAll.num} lo permite desde cualquier sitio`, rule: allowAll };
    if (allowSome) return { ...base, level: "lan", why: `Regla #${allowSome.num}: solo desde ${allowSome.from}`, rule: allowSome };
    if (allowTs) return { ...base, level: "tailscale", why: `Regla #${allowTs.num}: solo por Tailscale`, rule: allowTs };
    if (defIn === "allow") return { ...base, level: outside, why: "La política por defecto de ufw permite entrar" };
    return { ...base, level: "blocked", why: "Ninguna regla lo permite (política por defecto: denegar)" };
  });
}

Object.assign(SHELLS, {
  firewall: () => `
    <div class="page-head"><div><h1>Firewall</h1><p id="fwSum">Qué puertos se pueden alcanzar y desde dónde.</p></div>
      <div class="btn-row"><button class="btn" id="fwReload">${icon("refresh")} Actualizar</button><button class="btn primary" id="fwAdd">${icon("plus")} Nueva regla</button></div></div>
    <div id="fwBody"></div>`,
});

LOADERS.firewall = async () => {
  $("#fwReload").onclick = LOADERS.firewall;
  $("#fwAdd").onclick = () => fwRuleDialog();
  const blocked = manageBlocked("firewall") || needsHost();
  if (blocked) { $("#fwBody").innerHTML = blocked; $("#fwAdd").disabled = true; return; }
  try { fw.data = await apiX("fw/status"); } catch (e) {
    $("#fwBody").innerHTML = `<div class="notice crit">${icon("warn")}<div>${esc(e.message)}</div></div>`; return;
  }
  if (!state.snap) await refreshNode(true);
  renderFirewall();
};

function renderFirewall() {
  const f = fw.data, s = state.snap;
  const ex = exposure(s, f);
  const n = (lvl) => ex.filter((x) => x.level === lvl).length;
  const ifIps = s.network.interfaces.flatMap((i) => i.ips.map((x) => x.split("/")[0]));
  const publicDirect = !!s.network.public_ip && ifIps.includes(s.network.public_ip);
  const dockerOpen = ex.filter((x) => x.fixDocker && (x.level === "internet" || x.level === "lan"));
  $("#fwSum").textContent = `ufw ${f.active ? "activo" : "desactivado"} · entrada por defecto: ${f.defaults?.incoming || "?"} · ${f.rules.length} reglas`;
  const q = fw.filter.toLowerCase();
  let rows = ex.filter((x) => fw.expo === "all" || (fw.expo === "exposed" ? ["internet", "lan"].includes(x.level) : x.level === fw.expo));
  rows = rows.filter((x) => match(q, String(x.port), x.service, x.proto, x.why)).sort((a, b) => a.port - b.port);
  $("#fwBody").innerHTML = `
    ${!f.active ? `<div class="notice crit">${icon("warn")}<div><b>ufw está desactivado:</b> todo lo que escucha en todas las interfaces es accesible. Actívalo desde una terminal (permitiendo SSH antes): <code>sudo ufw allow OpenSSH && sudo ufw enable</code></div></div>` : ""}
    ${publicDirect ? `<div class="notice warn">${icon("network")}<div><b>Este servidor tiene una IP pública directa (${esc(s.network.public_ip)}).</b> Lo que figure como <span class="expo internet">Internet</span> se puede alcanzar desde cualquier parte del mundo, sin router de por medio.</div></div>` : ""}
    ${dockerOpen.length ? `<div class="notice warn">${icon("containers")}<div><b>${dockerOpen.length} puerto${dockerOpen.length > 1 ? "s" : ""} de Docker se salta${dockerOpen.length > 1 ? "n" : ""} ufw.</b> Docker añade sus reglas antes que ufw, así que aunque deniegues el puerto en ufw sigue abierto.
      La forma segura de cerrarlos es publicarlos solo en local o en Tailscale en su <code>docker-compose.yml</code>. Pulsa “Cómo cerrarlo” en cada fila.</div></div>` : ""}
    <div class="stat-cards">
      <div class="stat-card ${n("internet") ? "crit" : "ok"}"><div class="l">Expuestos a internet</div><div class="v">${n("internet")}</div></div>
      <div class="stat-card ${n("lan") ? "warn" : ""}"><div class="l">Solo red local / restringidos</div><div class="v">${n("lan")}</div></div>
      <div class="stat-card"><div class="l">Solo Tailscale</div><div class="v">${n("tailscale")}</div></div>
      <div class="stat-card ok"><div class="l">Bloqueados o locales</div><div class="v">${n("blocked") + n("local")}</div></div>
    </div>
    <div class="sec-title"><h2>Exposición por puerto</h2></div>
    <div class="toolbar">
      <label class="search">${icon("search")}<input type="search" id="fwFilter" placeholder="Puerto, servicio…" value="${esc(fw.filter)}"></label>
      ${seg("fwExpo", [["exposed", `Expuestos<span class="n">${n("internet") + n("lan")}</span>`], ["tailscale", `Tailscale<span class="n">${n("tailscale")}</span>`], ["blocked", `Bloqueados<span class="n">${n("blocked")}</span>`], ["local", `Locales<span class="n">${n("local")}</span>`], ["all", `Todos<span class="n">${ex.length}</span>`]], fw.expo)}
    </div>
    <div class="card table-wrap"><table class="tbl"><thead><tr><th class="num">Puerto</th><th>Servicio</th><th>Accesible desde</th><th class="hide-sm">Por qué</th><th></th></tr></thead><tbody>
      ${rows.map((x) => `<tr>
        <td class="num"><span class="name">${x.port}</span><span class="dim">/${x.proto}</span></td>
        <td>${x.ctr ? `<span class="tag c">${esc(x.ctr)}</span>` : esc(x.service)}</td>
        <td><span class="expo ${EXPO[x.level][1]}">${EXPO[x.level][0]}</span></td>
        <td class="hide-sm muted" style="font-size:12.5px">${esc(x.why)}</td>
        <td class="num">${(f.ssh_ports || [22]).includes(x.port) && x.proto === "tcp" ? `<span class="dim" style="font-size:12px" title="Para no perder el acceso, SSH se gestiona desde la terminal">SSH</span>` : x.fixDocker && x.level !== "local" ? `<button class="btn sm" data-fw-docker="${x.proto}:${x.port}">Cómo cerrarlo</button>`
          : x.rule && x.rule.action !== "DENY" && !x.rule.lifeline && ["internet", "lan"].includes(x.level) ? `<button class="btn sm" data-fw-ts="${x.proto}:${x.port}:${x.rule.num}">Solo Tailscale</button>`
          : ["internet", "lan"].includes(x.level) && !x.docker ? `<button class="btn sm" data-fw-ts="${x.proto}:${x.port}:">Solo Tailscale</button>` : ""}</td>
      </tr>`).join("") || `<tr><td colspan="5" class="empty">Nada en esta categoría 🎉</td></tr>`}
    </tbody></table></div>
    <div class="sec-title"><h2>Reglas de ufw</h2><span class="dim" style="font-size:12.5px">Se evalúan en orden: la primera que coincide gana</span></div>
    <div class="card table-wrap"><table class="tbl"><thead><tr><th class="num">#</th><th>Destino</th><th>Acción</th><th>Desde</th><th class="hide-sm">Comentario</th><th></th></tr></thead><tbody>
      ${f.rules.map((r) => `<tr>
        <td class="num dim">${r.num}</td>
        <td class="mono">${esc(r.to)}${r.v6 ? ' <span class="tag">v6</span>' : ""}</td>
        <td><span class="tag ${r.action === "ALLOW" ? "ok" : r.action === "LIMIT" ? "" : "warn"}">${esc(r.action)} ${esc(r.direction)}</span></td>
        <td class="mono muted">${esc(r.from)}</td>
        <td class="hide-sm dim">${esc(r.comment || "")}</td>
        <td class="num">${r.lifeline && r.action !== "DENY" ? `<span class="tag" title="Mantiene tu acceso por SSH o Tailscale">${icon("shield").replace("<svg", '<svg width="11" height="11" style="vertical-align:-1px"')} protegida</span>`
          : `<button class="btn sm ghost icon-only" title="Borrar regla" data-fw-del="${r.num}">${icon("trash")}</button>`}</td>
      </tr>`).join("") || `<tr><td colspan="6" class="empty">${f.active ? "Sin reglas" : "ufw desactivado"}</td></tr>`}
    </tbody></table></div>
    ${f.docker_user.length ? `<div class="sec-title"><h2>Cadena DOCKER-USER</h2></div><div class="logbox">${f.docker_user.map(esc).join("\n")}</div>` : ""}`;
  $("#fwFilter").oninput = (e) => { fw.filter = e.target.value; const pos = e.target.selectionStart; renderFirewall(); const i = $("#fwFilter"); i.focus(); i.setSelectionRange(pos, pos); };
  $("#fwExpo").onclick = (e) => { const b = e.target.closest("button"); if (b) { fw.expo = b.dataset.v; renderFirewall(); } };
  $("#fwBody").onclick = async (e) => {
    const del = e.target.closest("[data-fw-del]"), ts = e.target.closest("[data-fw-ts]"), dk = e.target.closest("[data-fw-docker]");
    if (del) {
      const r = f.rules.find((x) => x.num === +del.dataset.fwDel);
      if (await dialog({ title: `¿Borrar la regla #${r.num}?`, danger: true, ok: "Borrar", body: `<p><code>${esc(r.raw)}</code></p><p>Si existe la misma regla para ${r.v6 ? "IPv4" : "IPv6"}, también se borra.</p>` })
        && await fwDelete(r)) LOADERS.firewall();
    } else if (ts) {
      const [proto, port, num] = ts.dataset.fwTs.split(":");
      const r = num ? f.rules.find((x) => x.num === +num) : null;
      const ok = await dialog({ title: `Dejar ${port}/${proto} solo para Tailscale`, ok: "Aplicar",
        body: `<p>Se añade una regla que permite <code>${port}/${proto}</code> solo por la interfaz <code>tailscale0</code>${r ? ` y se borra la regla #${r.num} (<code>${esc(r.raw)}</code>) que lo abre a todos` : ""}.</p><p>Quien lo use desde fuera del tailnet perderá el acceso.</p>` });
      if (!ok) return;
      const added = await act(`${port}/${proto} permitido por Tailscale`, () => apiX("fw/rule", { method: "POST", body: { port: +port, proto, source: "tailscale", comment: "solo tailscale" } }));
      // la regla nueva va al final, así que el número de la vieja no cambia; aun así se verifica con raw
      if (added && r) await fwDelete(r);
      LOADERS.firewall();
    } else if (dk) {
      const [proto, port] = dk.dataset.fwDocker.split(":");
      const x = exposure(state.snap, f).find((y) => y.proto === proto && String(y.port) === port);
      const ts4 = (state.snap.network.tailscale?.ips || []).find((i) => i.includes("."));
      const c = state.snap.containers.items.find((i) => i.name === x.ctr);
      const inner = c?.ports.find((pp) => pp.match(/(\d+)→/)?.[1] === port)?.match(/→(\d+)/)?.[1] || port;
      dialog({ title: `Cerrar ${port}/${proto}${x.ctr ? ` (${x.ctr})` : ""}`, ok: "Entendido",
        body: `<p>Docker se salta ufw, así que hay que cambiar <b>dónde publica</b> el puerto. En el <code>docker-compose.yml</code>${c?.project ? ` del proyecto <code>${esc(c.project)}</code>` : ""}, cambia:</p>
          <p><code>- "${port}:${inner}"</code></p><p>por una de estas:</p>
          <p>Solo este servidor (detrás de un proxy o de <code>tailscale serve</code>):<br><code>- "127.0.0.1:${port}:${inner}"</code></p>
          ${ts4 ? `<p>Solo por Tailscale:<br><code>- "${ts4}:${port}:${inner}"</code></p>` : ""}
          <p>Después: <code>docker compose up -d</code> en esa carpeta.</p>` });
    }
  };
}

// Borra una regla y su gemela IPv6/IPv4 (ufw crea las dos al añadir una regla sin IP concreta).
async function fwDelete(r) {
  const twinOf = (x, rules) => rules.find((y) => y.v6 !== x.v6 && y.to === x.to && y.action === x.action && y.direction === x.direction
    && y.from.replace(/\s*\(v6\)/, "") === x.from.replace(/\s*\(v6\)/, "") && (y.comment || "") === (x.comment || ""));
  if (!await act(`Regla #${r.num} borrada`, () => apiX("fw/delete", { method: "POST", body: { num: r.num, raw: r.raw } }))) return false;
  const fresh = await apiX("fw/status");
  const twin = twinOf(r, fresh.rules);
  if (twin && !(twin.lifeline && twin.action !== "DENY")) {
    await act(`Regla gemela ${twin.v6 ? "IPv6" : "IPv4"} #${twin.num} borrada`, () => apiX("fw/delete", { method: "POST", body: { num: twin.num, raw: twin.raw } }));
  }
  return true;
}

async function fwRuleDialog() {
  const body = `<div class="form-grid" style="margin-top:6px">
      <label class="field">Puerto<input class="input" id="fwPort" type="number" min="1" max="65535" placeholder="8080"></label>
      <label class="field">Protocolo<select class="input" id="fwProto"><option value="tcp">TCP</option><option value="udp">UDP</option><option value="any">Ambos</option></select></label>
      <label class="field">Acción<select class="input" id="fwAction"><option value="allow">Permitir</option><option value="deny">Denegar</option><option value="limit">Limitar (anti fuerza bruta)</option></select></label>
      <label class="field">Desde<select class="input" id="fwSource"><option value="tailscale">Solo Tailscale</option><option value="cidr">Una red / IP</option><option value="any">Cualquier sitio</option></select></label>
      <label class="field" id="fwCidrWrap" style="display:none">Red o IP<input class="input" id="fwCidr" placeholder="192.168.1.0/24"></label>
      <label class="field">Comentario<input class="input" id="fwComment" placeholder="opcional" maxlength="60"></label>
    </div>
    <p style="margin-top:14px">Comando que se ejecutará:</p><div class="cmd" id="fwPreview">—</div>
    <p class="dim" style="font-size:12px;margin-top:10px">Recuerda: no afecta a puertos publicados por Docker.</p>`;
  const p = dialog({ title: "Nueva regla de firewall", body, ok: "Aplicar regla" });
  const val = () => ({ port: +$("#fwPort").value, proto: $("#fwProto").value, action: $("#fwAction").value,
    source: $("#fwSource").value, cidr: $("#fwCidr").value || null, comment: $("#fwComment").value || null });
  const prev = async () => {
    $("#fwCidrWrap").style.display = $("#fwSource").value === "cidr" ? "" : "none";
    const v = val();
    if (!v.port) { $("#fwPreview").textContent = "—"; return; }
    try { $("#fwPreview").textContent = (await apiX("fw/preview", { method: "POST", body: v })).command; }
    catch (e) { $("#fwPreview").textContent = `⚠ ${e.message}`; }
  };
  ["fwPort", "fwProto", "fwAction", "fwSource", "fwCidr", "fwComment"].forEach((id) => ($(`#${id}`).oninput = prev));
  setTimeout(() => $("#fwPort").focus(), 0);
  const ok = await p;
  if (!ok) return;
  const v = val();
  if (v.source === "any" && v.action === "allow" &&
      !(await dialog({ title: "¿Abrir a cualquier sitio?", danger: true, ok: "Sí, abrir", body: `<p>El puerto <code>${v.port}</code> quedará accesible desde ${state.snap?.network.public_ip ? "internet" : "toda la red"}. ¿Seguro? Si solo lo usas tú, mejor “Solo Tailscale”.</p>` }))) return;
  if (await act("Regla aplicada", () => apiX("fw/rule", { method: "POST", body: v }))) LOADERS.firewall();
}

// ---------------------------------------------------------------- usuarios
const KIND_ES = { local: "Cuenta del panel", linux: "Usuario Linux", linux_group: "Grupo Linux", github: "GitHub" };
const VIEW_ES = { overview: "Resumen", alerts: "Alertas", history: "Historial", containers: "Contenedores", processes: "Procesos",
  network: "Red", ports: "Puertos", tailscale: "Tailscale", storage: "Almacenamiento", hardware: "Hardware" };
const MANAGE_ES = { containers: "Contenedores", files: "Archivos", services: "Servicios", firewall: "Firewall", audit: "Registro", users: "Usuarios", mail: "Correo", minecraft: "Minecraft", ai: "IA (Claude Code)" };
const ROLE_DESC = { admin: "Todo", operator: "Ve todo · gestiona contenedores y servicios", viewer: "Ve todo · no cambia nada", personalizado: "elige abajo qué ve y qué gestiona" };
const acc = { data: null };

Object.assign(SHELLS, {
  users: () => `
    <div class="page-head"><div><h1>Usuarios</h1><p>Quién puede entrar al panel y qué puede ver o hacer. El login es obligatorio para todos.</p></div>
      <button class="btn primary" id="accNew">${icon("plus")} Nuevo acceso</button></div>
    <div id="accBody"></div>`,
});

LOADERS.users = async () => {
  $("#accNew").onclick = () => accountDialog();
  if (!can("users")) { $("#accBody").innerHTML = manageBlocked("users"); $("#accNew").disabled = true; return; }
  try { acc.data = await api("/api/access"); } catch (e) {
    $("#accBody").innerHTML = `<div class="notice crit">${icon("warn")}<div>${esc(e.message)}</div></div>`; return;
  }
  renderAccess();
};

function permSummary(p) {
  if (!p) return "—";
  const role = p.role || "viewer";
  let txt = ROLE_DESC[role] || role;
  if (role === "personalizado") {
    const v = (p.view || []).filter((x) => x !== "overview").map((x) => VIEW_ES[x]).join(", ");
    const m = (p.manage || []).map((x) => MANAGE_ES[x]).join(", ");
    txt = `Ve: ${v || "solo resumen"}${m ? ` · gestiona: ${m}` : ""}`;
  }
  const extra = [p.nodes?.length ? `nodos: ${p.nodes.join(", ")}` : "", p.files?.length ? `carpetas: ${p.files.join(", ")}` : ""].filter(Boolean).join(" · ");
  return `<span class="tag ${role === "admin" ? "ok" : ""}">${esc(ROLE_ES[role] || role)}</span> <span class="muted" style="font-size:12.5px">${esc(txt)}</span>${extra ? `<div class="dim" style="font-size:12px;margin-top:2px">${esc(extra)}</div>` : ""}`;
}

function renderAccess() {
  const d = acc.data;
  const me = d.me;
  const isMe = (a) => (a.kind === me.kind && a.name === me.name);
  $("#accBody").innerHTML = `
    ${d.github ? "" : `<div class="notice info">${icon("user")}<div><b>Entrar con GitHub está desactivado.</b> Para activarlo:
      <ol style="margin:6px 0 0;padding-left:18px">
        <li>En GitHub → Settings → Developer settings → <b>OAuth Apps</b> → New OAuth App.</li>
        <li>Homepage URL: <code>${esc(d.github_callback.replace("/api/auth/github/callback", ""))}</code> · Authorization callback URL: ${copy(d.github_callback)}</li>
        <li>Pon <code>GITHUB_CLIENT_ID</code> y <code>GITHUB_CLIENT_SECRET</code> en el <code>.env</code> y reinicia el monitor.</li>
        <li>Aquí, añade un acceso de tipo <b>GitHub</b> con tu usuario de GitHub.</li></ol></div></div>`}
    <div class="card table-wrap"><table class="tbl"><thead><tr><th>Acceso</th><th>Tipo</th><th>Permisos</th><th class="hide-sm">Último acceso</th><th></th></tr></thead><tbody>
      ${d.accounts.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name)).map((a) => `<tr style="${a.disabled ? "opacity:.5" : ""}">
        <td><span class="name">${esc(a.name)}</span>${a.display ? ` <span class="dim">· ${esc(a.display)}</span>` : ""}${isMe(a) ? ' <span class="tag ok">tú</span>' : ""}${a.disabled ? ' <span class="tag warn">desactivado</span>' : ""}</td>
        <td><span class="kind ${a.kind}">${esc(KIND_ES[a.kind])}</span></td>
        <td>${permSummary(a.perms)}</td>
        <td class="hide-sm dim">${a.last_login ? esc(fmtWhen(a.last_login)) : a.kind === "linux_group" ? "—" : "nunca"}</td>
        <td><div class="row-actions" style="opacity:1">
          <button class="btn sm ghost icon-only" title="Editar permisos" data-acc-edit="${a.kind}:${esc(a.name)}">${icon("edit")}</button>
          ${a.kind === "local" ? `<button class="btn sm ghost" title="Cambiar contraseña" data-acc-pw="${esc(a.name)}">Contraseña</button>` : ""}
          ${isMe(a) ? "" : `<button class="btn sm ghost" data-acc-dis="${a.kind}:${esc(a.name)}:${a.disabled ? 0 : 1}">${a.disabled ? "Activar" : "Desactivar"}</button>
          <button class="btn sm ghost icon-only" title="Borrar" data-acc-del="${a.kind}:${esc(a.name)}">${icon("trash")}</button>`}
        </div></td></tr>`).join("") || `<tr><td colspan="5" class="empty">Sin cuentas</td></tr>`}
    </tbody></table></div>
    <div class="sec-title"><h2>Sesiones abiertas</h2></div>
    <div class="card table-wrap"><table class="tbl"><thead><tr><th>Quién</th><th>Tipo</th><th class="hide-sm">IP</th><th class="hide-sm">Inició</th><th>Última actividad</th><th></th></tr></thead><tbody>
      ${d.sessions.sort((a, b) => b.last - a.last).map((x) => `<tr><td class="name">${esc(x.user)}</td><td><span class="kind ${x.kind}">${esc(KIND_ES[x.kind] || x.kind)}</span></td>
        <td class="hide-sm mono dim">${esc(x.ip || "")}</td><td class="hide-sm dim">${esc(fmtWhen(x.created))}</td><td class="dim">${esc(fmtAgo(x.last))}</td>
        <td class="num"><button class="btn sm ghost" data-acc-revoke="${esc(x.id)}">Cerrar</button></td></tr>`).join("") || `<tr><td colspan="6" class="empty">Ninguna</td></tr>`}
    </tbody></table></div>`;
  $("#accBody").onclick = async (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    const [kind, ...rest] = (t.dataset.accEdit || t.dataset.accDis || t.dataset.accDel || "").split(":");
    if (t.dataset.accEdit) accountDialog(d.accounts.find((a) => a.kind === kind && a.name === rest.join(":")));
    else if (t.dataset.accPw) {
      const pw = await dialog({ title: `Nueva contraseña para ${t.dataset.accPw}`, ok: "Cambiar", body: `<p>Mínimo 10 caracteres. Se cerrarán sus sesiones abiertas.</p>`, input: { placeholder: "nueva contraseña" } });
      if (pw && await act("Contraseña cambiada", () => postJSON("/api/access/password", { name: t.dataset.accPw, password: pw }))) LOADERS.users();
    } else if (t.dataset.accDis) {
      const off = rest.pop() === "1", name = rest.join(":");
      if (off && !(await dialog({ title: `¿Desactivar ${name}?`, body: "<p>No podrá entrar y se cierran sus sesiones. Puedes reactivarlo cuando quieras.</p>", ok: "Desactivar", danger: true }))) return;
      if (await act(off ? "Desactivado" : "Activado", () => postJSON("/api/access/disable", { kind, name, disabled: off }))) LOADERS.users();
    } else if (t.dataset.accDel) {
      const name = rest.join(":");
      if (await dialog({ title: `¿Borrar el acceso ${name}?`, body: `<p>${esc(KIND_ES[kind])}. Se cierran sus sesiones.${kind === "linux" ? " El usuario de Linux no se toca, solo pierde el acceso al panel." : ""}</p>`, ok: "Borrar", danger: true })
        && await act("Acceso borrado", () => postJSON("/api/access/delete", { kind, name }))) LOADERS.users();
    } else if (t.dataset.accRevoke) {
      if (await act("Sesión cerrada", () => postJSON("/api/access/revoke", { id: t.dataset.accRevoke }))) LOADERS.users();
    }
  };
}

async function postJSON(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Homelab": "1" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.detail || `Error ${r.status}`);
  return d;
}

async function accountDialog(a = null) {
  const d = acc.data, editing = !!a;
  const p = a?.perms || { role: "viewer" };
  const kindSel = `<select class="input" id="acKind" ${editing ? "disabled" : ""}>${Object.entries(KIND_ES).map(([k, l]) => `<option value="${k}" ${(a?.kind || "local") === k ? "selected" : ""}>${l}</option>`).join("")}</select>`;
  const checks = (id, opts, sel, labels, lock = []) => `<div class="chk-grid" id="${id}">${opts.map((o) => `<label class="chk"><input type="checkbox" value="${o}" ${sel.includes(o) || lock.includes(o) ? "checked" : ""} ${lock.includes(o) ? "disabled" : ""}>${esc(labels[o] || o)}</label>`).join("")}</div>`;
  const body = `
    <div class="form-grid">
      <label class="field">Tipo${kindSel}</label>
      <label class="field">Nombre<input class="input" id="acName" list="acList" value="${esc(a?.name || "")}" ${editing ? "disabled" : ""} autocomplete="off" spellcheck="false"></label>
      <label class="field" id="acDisplayWrap">Nombre visible<input class="input" id="acDisplay" value="${esc(a?.display || "")}" placeholder="opcional"></label>
      <label class="field" id="acPwWrap">Contraseña<input class="input" id="acPw" type="password" autocomplete="new-password" placeholder="mín. 10 caracteres"></label>
    </div>
    <datalist id="acList"></datalist>
    <p class="dim" id="acHint" style="font-size:12px;margin:8px 0 0"></p>
    <fieldset><legend>Rol</legend>
      <select class="input" id="acRole">${[...d.roles, "personalizado"].map((r) => `<option value="${r}" ${p.role === r ? "selected" : ""}>${esc(ROLE_ES[r] || r)} — ${esc(ROLE_DESC[r])}</option>`).join("")}</select>
      <div id="acCustom" style="margin-top:10px">
        <div class="muted" style="font-size:12px">Puede ver</div>${checks("acView", d.view, p.view || [], VIEW_ES, ["overview"])}
        <div class="muted" style="font-size:12px;margin-top:10px">Puede gestionar</div>${checks("acManage", d.manage, p.manage || [], MANAGE_ES)}
      </div>
    </fieldset>
    <fieldset><legend>Límites (opcional)</legend>
      <div class="muted" style="font-size:12px">Nodos (sin marcar = todos)</div>${checks("acNodes", d.nodes, p.nodes || [], { local: "local (este servidor)" })}
      <label class="field" style="margin-top:10px">Carpetas en Archivos (una por línea; vacío = todas)<textarea class="input" id="acFiles" rows="2" placeholder="/srv/fotos">${esc((p.files || []).join("\n"))}</textarea></label>
    </fieldset>`;
  const pr = dialog({ title: editing ? `Editar acceso: ${a.name}` : "Nuevo acceso", body, ok: editing ? "Guardar" : "Crear", wide: true });
  const sync = () => {
    const k = $("#acKind").value;
    $("#acPwWrap").style.display = k === "local" && !editing ? "" : "none";
    $("#acDisplayWrap").style.display = k === "local" || k === "github" ? "" : "none";
    $("#acCustom").style.display = $("#acRole").value === "personalizado" ? "" : "none";
    $("#acList").innerHTML = (k === "linux" ? d.linux_users.map((u) => `<option value="${esc(u.name)}">${esc(u.gecos)}</option>`) : k === "linux_group" ? d.linux_groups.map((g) => `<option value="${esc(g)}">`) : []).join("");
    $("#acHint").textContent = { local: "Cuenta propia del panel, con su contraseña.", linux: "Entra con su usuario y contraseña de Linux de este servidor.",
      linux_group: "Cualquier usuario de este grupo de Linux podrá entrar con su contraseña de Linux.", github: "Usuario de GitHub (el de github.com/usuario)." }[k];
  };
  $("#acKind").onchange = $("#acRole").onchange = sync;
  sync();
  if (!(await pr)) return;
  const vals = (id) => $$(`#${id} input:checked`).map((x) => x.value);
  const role = $("#acRole").value;
  const perms = { role, nodes: vals("acNodes"), files: $("#acFiles").value.split("\n").map((x) => x.trim()).filter(Boolean) };
  if (role === "personalizado") Object.assign(perms, { view: vals("acView"), manage: vals("acManage") });
  const body2 = { kind: $("#acKind").value, name: $("#acName").value.trim(), display: $("#acDisplay").value, perms };
  if (!editing && body2.kind === "local") body2.password = $("#acPw").value;
  if (await act(editing ? "Permisos guardados" : "Acceso creado", () => postJSON("/api/access/account", body2))) LOADERS.users();
}

// para cuentas locales: cambiar la propia contraseña
window.changeOwnPassword = async () => {
  const body = `<label class="field">Contraseña actual<input class="input" id="opCur" type="password" autocomplete="current-password"></label>
    <label class="field" style="margin-top:10px">Nueva (mín. 10 caracteres)<input class="input" id="opNew" type="password" autocomplete="new-password"></label>`;
  if (!(await dialog({ title: "Cambiar mi contraseña", body, ok: "Cambiar" }))) return;
  await act("Contraseña cambiada", () => postJSON("/api/me/password", { current: $("#opCur").value, new: $("#opNew").value }));
};

// ------------------------------------------------------------------ correo
const mailS = { data: null, tab: "emails", filter: "", status: "all", detail: {}, domain: {} };
const EV = {  // estado del último evento de Resend -> [texto, clase]
  delivered: ["Entregado", "ok"], opened: ["Abierto", "ok"], clicked: ["Clic", "ok"], sent: ["Enviado", ""],
  queued: ["En cola", ""], scheduled: ["Programado", ""], delivery_delayed: ["Retrasado", "warn"],
  bounced: ["Rebotado", "crit"], failed: ["Falló", "crit"], complained: ["Marcado spam", "crit"],
  suppressed: ["Suprimido", "warn"], canceled: ["Cancelado", ""],
};
const DOM = { verified: ["Verificado", "ok"], pending: ["Pendiente", "warn"], not_started: ["Sin iniciar", "warn"],
  partially_verified: ["Parcial", "warn"], partially_failed: ["Falló en parte", "crit"], failed: ["Falló", "crit"], temporary_failure: ["Fallo temporal", "warn"] };
const evTag = (e) => { const [t, c] = EV[e] || [e || "—", ""]; return `<span class="tag ${c === "crit" ? "warn" : c}" style="${c === "crit" ? "color:var(--crit)" : ""}">${esc(t)}</span>`; };
const domTag = (st) => { const [t, c] = DOM[st] || [st, ""]; return `<span class="tag ${c === "crit" ? "warn" : c}" style="${c === "crit" ? "color:var(--crit)" : ""}">${esc(t)}</span>`; };
const toList = (v) => (Array.isArray(v) ? v : v ? [v] : []).join(", ");

Object.assign(SHELLS, {
  mail: () => `
    <div class="page-head"><div><h1>Correo</h1><p id="mailSum">Tus envíos con Resend y las alertas del servidor por correo.</p></div>
      <div class="btn-row"><button class="btn" id="mailReload">${icon("refresh")} Actualizar</button><a class="btn ghost" href="https://resend.com/emails" target="_blank" rel="noopener">Abrir Resend ↗</a></div></div>
    <div id="mailBody"></div>`,
});

LOADERS.mail = async () => {
  $("#mailReload").onclick = LOADERS.mail;
  if (!can("mail")) { $("#mailBody").innerHTML = manageBlocked("mail"); return; }
  try { mailS.data = await api("/api/mail"); } catch (e) {
    $("#mailBody").innerHTML = `<div class="notice crit">${icon("warn")}<div>${esc(e.message)}</div></div>`; return;
  }
  renderMail();
};

function renderMail() {
  const d = mailS.data;
  if (!d.configured) {
    $("#mailBody").innerHTML = `<div class="notice info">${icon("mail")}<div><b>Conecta tu cuenta de Resend.</b>
      <ol style="margin:6px 0 0;padding-left:18px"><li>En <a class="link" href="https://resend.com/api-keys" target="_blank" rel="noopener">resend.com/api-keys</a> crea una clave con permiso <b>Full access</b> (para ver envíos y dominios).</li>
      <li>Ponla en el <code>.env</code> como <code>RESEND_API_KEY=re_…</code> y ejecuta <code>docker compose up -d</code>.</li></ol></div></div>`;
    return;
  }
  const emails = d.emails || [];
  const count = (pred) => emails.filter(pred).length;
  const bad = count((e) => ["bounced", "failed", "complained"].includes(e.last_event));
  const okN = count((e) => ["delivered", "opened", "clicked"].includes(e.last_event));
  const verified = (d.domains || []).filter((x) => x.status === "verified").length;
  $("#mailSum").textContent = d.error ? "Conectado con limitaciones" : `${emails.length} envíos recientes · ${verified}/${(d.domains || []).length} dominios verificados`;
  const tabs = [["emails", "Envíos"], ["domains", "Dominios"], ["alerts", "Alertas por correo"], ["keys", "Claves API"]];
  $("#mailBody").innerHTML = `
    ${d.error ? `<div class="notice warn">${icon("warn")}<div>${esc(d.error)}${d.restricted ? "<br>Las <b>alertas por correo</b> sí funcionan con esta clave." : ""}</div></div>` : ""}
    ${d.error ? "" : `<div class="stat-cards">
      <div class="stat-card"><div class="l">Envíos recientes</div><div class="v">${emails.length}${d.has_more ? "+" : ""}</div></div>
      <div class="stat-card ok"><div class="l">Entregados / abiertos</div><div class="v">${okN}</div></div>
      <div class="stat-card ${bad ? "crit" : ""}"><div class="l">Rebotes, fallos o spam</div><div class="v">${bad}</div></div>
      <div class="stat-card ${verified < (d.domains || []).length ? "warn" : "ok"}"><div class="l">Dominios verificados</div><div class="v">${verified}/${(d.domains || []).length}</div></div>
      ${Object.entries(d.quota || {}).map(([k, v]) => `<div class="stat-card"><div class="l">Cuota ${k.includes("daily") ? "diaria" : "mensual"} usada</div><div class="v">${esc(v)}</div></div>`).join("")}
    </div>`}
    <div class="tabs">${tabs.map(([k, l]) => `<button data-mtab="${k}" class="${mailS.tab === k ? "on" : ""}">${l}</button>`).join("")}</div>
    <div id="mailTab"></div>`;
  $$("[data-mtab]").forEach((b) => (b.onclick = () => { mailS.tab = b.dataset.mtab; renderMail(); }));
  ({ emails: mailEmails, domains: mailDomains, alerts: mailAlerts, keys: mailKeys })[mailS.tab]();
}

function mailEmails() {
  const d = mailS.data;
  if (d.error) { $("#mailTab").innerHTML = `<div class="empty">No disponible con esta clave.</div>`; return; }
  const all = d.emails || [];
  const groups = { all: () => true, ok: (e) => ["delivered", "opened", "clicked"].includes(e.last_event),
    bad: (e) => ["bounced", "failed", "complained", "suppressed", "delivery_delayed"].includes(e.last_event),
    pending: (e) => ["queued", "scheduled", "sent"].includes(e.last_event) };
  const n = (k) => all.filter(groups[k]).length;
  const q = mailS.filter.toLowerCase();
  const items = all.filter(groups[mailS.status]).filter((e) => match(q, toList(e.to), e.from, e.subject));
  $("#mailTab").innerHTML = `
    <div class="toolbar">
      <label class="search">${icon("search")}<input type="search" id="mailFilter" placeholder="Destinatario, asunto, remitente…" value="${esc(mailS.filter)}"></label>
      ${seg("mailStatus", [["all", `Todos<span class="n">${n("all")}</span>`], ["ok", `Entregados<span class="n">${n("ok")}</span>`], ["pending", `En curso<span class="n">${n("pending")}</span>`], ["bad", `Con problemas<span class="n">${n("bad")}</span>`]], mailS.status)}
    </div>
    <div class="card table-wrap"><table class="tbl"><thead><tr><th>Para</th><th>Asunto</th><th>Estado</th><th class="hide-sm">De</th><th class="num">Cuándo</th><th class="chev"></th></tr></thead><tbody>
      ${items.map((e) => `<tr data-open="email:${esc(e.id)}">
        <td class="trunc" style="max-width:220px">${esc(toList(e.to))}</td>
        <td class="trunc name" style="max-width:340px">${esc(e.subject || "(sin asunto)")}</td>
        <td>${evTag(e.last_event)}</td>
        <td class="hide-sm dim trunc" style="max-width:200px">${esc(e.from)}</td>
        <td class="num dim">${esc(fmtWhen(Date.parse(e.created_at) / 1000))}</td>
        <td class="chev">${icon("chev").replace("<svg", '<svg width="14" height="14"')}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">Sin envíos${q ? " que coincidan" : ""}</td></tr>`}
    </tbody></table>${d.has_more ? `<div class="tbl-foot">Se muestran los 100 más recientes. El resto, en <a class="link" href="https://resend.com/emails" target="_blank" rel="noopener">Resend</a>.</div>` : ""}</div>`;
  $("#mailFilter").oninput = (e) => { mailS.filter = e.target.value; const pos = e.target.selectionStart; mailEmails(); const f = $("#mailFilter"); f.focus(); f.setSelectionRange(pos, pos); };
  $("#mailStatus").onclick = (e) => { const b = e.target.closest("button"); if (b) { mailS.status = b.dataset.v; mailEmails(); } };
}

function mailDomains() {
  const d = mailS.data;
  if (d.error) { $("#mailTab").innerHTML = `<div class="empty">No disponible con esta clave.</div>`; return; }
  $("#mailTab").innerHTML = `<div class="card table-wrap"><table class="tbl"><thead><tr><th>Dominio</th><th>Estado</th><th class="hide-sm">Región</th><th class="hide-sm">Envío / recepción</th><th class="hide-sm">Creado</th><th class="chev"></th></tr></thead><tbody>
    ${(d.domains || []).map((x) => `<tr data-open="domain:${esc(x.id)}">
      <td class="name">${esc(x.name)}</td><td>${domTag(x.status)}</td><td class="hide-sm dim">${esc(x.region || "")}</td>
      <td class="hide-sm dim">${x.capabilities ? `${x.capabilities.sending === "enabled" ? "envía" : "—"} · ${x.capabilities.receiving === "enabled" ? "recibe" : "no recibe"}` : "—"}</td>
      <td class="hide-sm dim">${esc(fmtWhen(Date.parse(x.created_at) / 1000))}</td>
      <td class="chev">${icon("chev").replace("<svg", '<svg width="14" height="14"')}</td></tr>`).join("") || `<tr><td colspan="6" class="empty">Sin dominios. Añádelos en Resend.</td></tr>`}
  </tbody></table></div>`;
}

function mailKeys() {
  const d = mailS.data;
  if (d.error) { $("#mailTab").innerHTML = `<div class="empty">No disponible con esta clave.</div>`; return; }
  $("#mailTab").innerHTML = `<div class="card table-wrap"><table class="tbl"><thead><tr><th>Nombre</th><th>Creada</th><th>Último uso</th></tr></thead><tbody>
    ${(d.api_keys || []).map((k) => `<tr><td class="name">${esc(k.name)}</td><td class="dim">${esc(fmtWhen(Date.parse(k.created_at) / 1000))}</td>
      <td class="dim">${k.last_used_at ? esc(fmtAgo(k.last_used_at)) : "nunca"}</td></tr>`).join("") || `<tr><td colspan="3" class="empty">Sin claves</td></tr>`}
  </tbody></table><div class="tbl-foot">Las claves se crean y borran en Resend: el panel no guarda ni muestra secretos.</div></div>`;
}

function mailAlerts() {
  const d = mailS.data, c = d.config;
  const senders = (d.domains || []).filter((x) => x.status === "verified").map((x) => `Homelab <alertas@${x.name}>`);
  $("#mailTab").innerHTML = `
    <div class="card">
      <div class="card-title">Avisos del servidor por correo</div>
      <label class="chk" style="margin-bottom:12px"><input type="checkbox" id="maEnabled" ${c.enabled ? "checked" : ""}> <b>Enviarme las alertas por correo</b></label>
      <div class="form-grid">
        <label class="field">Remitente (de un dominio verificado)<input class="input" id="maFrom" list="maSenders" value="${esc(c.from)}" placeholder="Homelab <alertas@tudominio.com>"></label>
        <label class="field">Destinatarios (separados por coma)<input class="input" id="maTo" value="${esc(c.to.join(", "))}" placeholder="tu@correo.com"></label>
        <label class="field">No repetir la misma alerta antes de (min)<input class="input" id="maCool" type="number" min="5" max="1440" value="${c.cooldown_min}"></label>
      </div>
      <datalist id="maSenders">${senders.map((x) => `<option value="${esc(x)}">`).join("")}</datalist>
      <div class="chk-grid" style="margin-top:14px">
        <label class="chk"><input type="checkbox" id="maCrit" ${c.levels.includes("crit") ? "checked" : ""}> Alertas críticas</label>
        <label class="chk"><input type="checkbox" id="maWarn" ${c.levels.includes("warn") ? "checked" : ""}> Avisos</label>
        <label class="chk"><input type="checkbox" id="maRes" ${c.send_resolved ? "checked" : ""}> Avisar cuando se resuelvan</label>
        <label class="chk"><input type="checkbox" id="maOff" ${c.node_offline ? "checked" : ""}> Nodo sin conexión</label>
      </div>
      <div class="btn-row" style="margin-top:16px"><button class="btn primary" id="maSave">Guardar</button><button class="btn" id="maTest">${icon("send")} Enviar correo de prueba</button></div>
      <p class="dim" style="font-size:12px;margin:12px 0 0">Las alertas que ya estaban activas al arrancar el monitor no se envían. Varias alertas a la vez llegan en un solo correo.</p>
    </div>
    <div class="sec-title"><h2>Últimos avisos enviados</h2></div>
    <div class="card table-wrap"><table class="tbl"><tbody>
      ${(d.sent_alerts || []).map((h) => `<tr><td class="dim mono" style="white-space:nowrap">${esc(fmtWhen(h.t))}</td><td>${esc(h.subject)}</td><td>${h.ok ? '<span class="tag ok">enviado</span>' : `<span class="tag warn" title="${esc(h.detail)}">error</span> <span class="dim">${esc(h.detail)}</span>`}</td></tr>`).join("") || `<tr><td class="empty">Ninguno desde que arrancó el monitor.</td></tr>`}
    </tbody></table></div>`;
  const val = () => ({ enabled: $("#maEnabled").checked, from: $("#maFrom").value, to: $("#maTo").value, cooldown_min: +$("#maCool").value || 60,
    levels: [$("#maCrit").checked && "crit", $("#maWarn").checked && "warn"].filter(Boolean), send_resolved: $("#maRes").checked, node_offline: $("#maOff").checked });
  $("#maSave").onclick = async () => { if (await act("Configuración guardada", () => postJSON("/api/mail/config", val()))) LOADERS.mail(); };
  $("#maTest").onclick = async () => {
    const v = val();
    if (await act("Correo de prueba enviado", () => postJSON("/api/mail/test", { from: v.from, to: v.to.split(",")[0].trim() }))) setTimeout(LOADERS.mail, 1500);
  };
}

// fichas de correo y de dominio (los datos se piden al abrirlas)
DRAWERS.email = (_s, id) => {
  const e = mailS.detail[id] || (mailS.data?.emails || []).find((x) => x.id === id);
  if (!e) return null;
  if (!mailS.detail[id]) api(`/api/mail/emails/${enc(id)}`).then((full) => { mailS.detail[id] = full; if (state.drawer?.key === id) { $("#drawerBody").dataset.k = ""; renderDrawer(); } }).catch(() => {});
  const full = mailS.detail[id];
  return {
    title: `<h3>${esc(e.subject || "(sin asunto)")}</h3><div class="sub">${evTag(e.last_event)} · ${esc(fmtWhen(Date.parse(e.created_at) / 1000))}</div>`,
    body: `${e.last_event === "scheduled" ? `<div class="btn-row" style="margin-bottom:12px"><button class="btn sm danger" data-mail-cancel="${esc(id)}">Cancelar envío programado</button></div>` : ""}
      <div class="card"><dl class="kv"><dt>De</dt><dd>${esc(e.from)}</dd><dt>Para</dt><dd>${esc(toList(e.to))}</dd>
        ${e.cc?.length ? `<dt>CC</dt><dd>${esc(toList(e.cc))}</dd>` : ""}${e.scheduled_at ? `<dt>Programado</dt><dd>${esc(e.scheduled_at)}</dd>` : ""}
        <dt>ID</dt><dd>${copy(e.id)}</dd>${full?.tags?.length ? `<dt>Etiquetas</dt><dd>${full.tags.map((t) => `<span class="tag">${esc(t.name)}=${esc(t.value)}</span>`).join("")}</dd>` : ""}</dl></div>
      <div class="card"><div class="card-title">Contenido</div>${!full ? '<div class="empty">Cargando…</div>'
        : full.html ? `<iframe sandbox="" referrerpolicy="no-referrer" style="width:100%;height:420px;border:0;border-radius:8px;background:#fff" srcdoc="${esc(full.html)}"></iframe>`
        : `<div class="cmd">${esc(full.text || "(vacío)")}</div>`}</div>`,
  };
};

DRAWERS.domain = (_s, id) => {
  const x = mailS.domain[id] || (mailS.data?.domains || []).find((y) => y.id === id);
  if (!x) return null;
  if (!mailS.domain[id]) api(`/api/mail/domains/${enc(id)}`).then((full) => { mailS.domain[id] = full; if (state.drawer?.key === id) { $("#drawerBody").dataset.k = ""; renderDrawer(); } }).catch(() => {});
  const recs = mailS.domain[id]?.records;
  return {
    title: `<h3>${esc(x.name)}</h3><div class="sub">${domTag(x.status)} · ${esc(x.region || "")}</div>`,
    body: `${x.status !== "verified" ? `<div class="btn-row" style="margin-bottom:12px"><button class="btn sm primary" data-mail-verify="${esc(id)}">${icon("refresh")} Volver a comprobar DNS</button></div>` : ""}
      <div class="card table-wrap"><div class="card-title pad">Registros DNS <span class="count">clic en el valor para copiar</span></div>
      ${!recs ? '<div class="empty">Cargando…</div>' : `<table class="tbl"><thead><tr><th>Tipo</th><th>Nombre</th><th>Valor</th><th>Estado</th></tr></thead><tbody>
        ${recs.map((r) => `<tr><td><span class="tag">${esc(r.record)}</span> <span class="dim">${esc(r.type)}</span></td><td class="mono" style="font-size:12px">${copy(r.name)}</td>
          <td class="mono" style="font-size:12px;max-width:180px;word-break:break-all">${copy(r.value || "", (r.value || "").length > 40 ? r.value.slice(0, 40) + "…" : r.value)}${r.priority != null ? ` <span class="dim">prio ${esc(r.priority)}</span>` : ""}</td>
          <td>${domTag(r.status)}</td></tr>`).join("")}</tbody></table>`}</div>`,
  };
};

$("#drawer").addEventListener("click", async (e) => {
  const c = e.target.closest("[data-mail-cancel]"), v = e.target.closest("[data-mail-verify]");
  if (c && await dialog({ title: "¿Cancelar el envío programado?", body: "<p>Un correo cancelado no se puede volver a programar.</p>", ok: "Cancelar envío", danger: true })
      && await act("Envío cancelado", () => postJSON(`/api/mail/emails/${enc(c.dataset.mailCancel)}/cancel`, {}))) {
    delete mailS.detail[c.dataset.mailCancel]; closeDrawer(); LOADERS.mail();
  }
  if (v && await act("Comprobación de DNS solicitada (puede tardar unos minutos)", () => postJSON(`/api/mail/domains/${enc(v.dataset.mailVerify)}/verify`, {}))) {
    delete mailS.domain[v.dataset.mailVerify]; setTimeout(LOADERS.mail, 2000);
  }
});

// las fichas de correo y dominio no dependen del snapshot: no se redibujan cada 3 s
const _openDrawer = openDrawer;
openDrawer = (type, key) => {
  _openDrawer(type, key);
  if ((type === "email" || type === "domain" || type === "mcplayer") && state.drawer) state.drawer.frozen = true;
};

// ------------------------------------------------------------ editor de archivos
const edPrefs = Object.assign({ vim: true, wrap: false }, JSON.parse(localStorage.getItem("hm-editor") || "{}"));
const ed = { cm: null, path: null, version: null, dirty: false, node: null, create: false, saving: false };
let edBundle = null;

function loadEditorBundle() {
  if (window.HMEditor) return Promise.resolve();
  if (!edBundle) {
    edBundle = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = document.querySelector('meta[name="editor-src"]').content;
      s.onload = resolve;
      s.onerror = () => { edBundle = null; reject(new Error("No se pudo cargar el editor")); };
      document.head.appendChild(s);
    });
  }
  return edBundle;
}

function edSetDirty(d) {
  ed.dirty = d;
  $("#edDirty").className = "dot " + (d ? "warn" : "idle");
  $("#edDirty").title = d ? "Cambios sin guardar" : "Sin cambios";
}

function edInfo(extra = "") {
  const lang = ed.cm?.language || "text";
  $("#edInfo").textContent = [ed.create ? "archivo nuevo" : `${ed.meta?.mode || ""} ${ed.meta?.owner || ""}`.trim(), lang, extra].filter(Boolean).join(" · ");
  $("#edHint").textContent = edPrefs.vim ? "Vim: i insertar · Esc normal · :w guardar · :q salir · :wq ambos" : "Ctrl+S guardar · Esc no cierra (usa ✕)";
}

async function openEditor(path, { create = false } = {}) {
  const node = state.nodeId;
  let meta = { content: "", version: null };
  try {
    await loadEditorBundle();
    if (!create) meta = await apiX(`files/read?path=${enc(path)}`, { nodeId: node });
  } catch (e) {
    if (e.message === "Not Found") e.message = "El ejecutor está desactualizado y no tiene el editor. Actualízalo con: docker compose --profile manage up -d";
    const dl = !create && /binario|UTF-8|admite hasta/.test(e.message);
    if (dl && await dialog({ title: "No se puede editar", body: `<p>${esc(e.message)}</p>`, ok: "Descargar" })) downloadFile(path, node);
    else if (!dl) toast(`✗ ${e.message}`, true);
    return;
  }
  Object.assign(ed, { path, node, create, version: meta.version, meta, saving: false });
  $("#editor").hidden = false;
  $("#edPath").textContent = `${state.nodes.length > 1 ? `[${state.nodes.find((n) => n.id === node)?.name || node}] ` : ""}${path}`;
  $("#edBody").innerHTML = "";
  ed.cm = window.HMEditor.create($("#edBody"), {
    doc: meta.content, filename: path, vim: edPrefs.vim, wrap: edPrefs.wrap,
    onChange: () => !ed.dirty && edSetDirty(true),
    onSave: () => editorSave(),
    onQuit: (saved) => closeEditor(saved),
  });
  $("#edLang").innerHTML = window.HMEditor.languages.map((l) => `<option ${l === ed.cm.language ? "selected" : ""}>${l}</option>`).join("");
  $("#edVim").classList.toggle("on", edPrefs.vim);
  $("#edWrap").classList.toggle("on", edPrefs.wrap);
  edSetDirty(create);
  edInfo(meta.crlf ? "finales de línea CRLF" : "");
  ed.cm.focus();
}

async function editorSave(force = false) {
  if (!ed.cm || ed.saving) return false;
  ed.saving = true;
  $("#edSave").disabled = true;
  try {
    const r = await apiX("files/write", { method: "POST", nodeId: ed.node,
      body: { path: ed.path, content: ed.cm.getValue(), version: force || ed.create ? null : ed.version, create: ed.create } });
    ed.version = r.version;
    ed.create = false;
    edSetDirty(false);
    edInfo(`guardado ${new Date().toLocaleTimeString()}`);
    toast(`✓ Guardado ${ed.path.split("/").pop()}`);
    return true;
  } catch (e) {
    if (/cambió en el disco/.test(e.message)) {
      ed.saving = false;
      const ok = await dialog({ title: "El archivo cambió en el disco", danger: true, ok: "Sobrescribir con mi versión",
        body: `<p>Alguien (u otro programa) modificó <code>${esc(ed.path)}</code> desde que lo abriste.</p><p>Si sobrescribes, se pierden esos cambios. Si prefieres verlos, cancela, copia lo tuyo y vuelve a abrir el archivo.</p>` });
      return ok ? editorSave(true) : false;
    }
    toast(`✗ No se guardó: ${e.message}`, true);
    return false;
  } finally {
    ed.saving = false;
    $("#edSave").disabled = false;
    ed.cm?.focus();
  }
}

async function closeEditor(justSaved = false) {
  if (!ed.cm) return;
  if (ed.dirty && !justSaved && !(await dialog({ title: "¿Cerrar sin guardar?", body: "<p>Perderás los cambios que no has guardado.</p>", ok: "Cerrar sin guardar", danger: true }))) {
    ed.cm.focus();
    return;
  }
  ed.cm.destroy();
  ed.cm = null;
  $("#editor").hidden = true;
  edSetDirty(false);
  if (state.sec === "files") LOADERS.files();
}

function downloadFile(path, node = state.nodeId) {
  const a = document.createElement("a");
  a.href = `/api/nodes/${enc(node)}/x/files/download?path=${enc(path)}`;
  a.download = "";
  a.click();
}

$("#edSave").onclick = () => editorSave();
$("#edClose").onclick = () => closeEditor();
$("#edVim").onclick = () => {
  edPrefs.vim = !edPrefs.vim;
  localStorage.setItem("hm-editor", JSON.stringify(edPrefs));
  ed.cm?.setVim(edPrefs.vim);
  $("#edVim").classList.toggle("on", edPrefs.vim);
  edInfo();
  ed.cm?.focus();
};
$("#edWrap").onclick = () => {
  edPrefs.wrap = !edPrefs.wrap;
  localStorage.setItem("hm-editor", JSON.stringify(edPrefs));
  ed.cm?.setWrap(edPrefs.wrap);
  $("#edWrap").classList.toggle("on", edPrefs.wrap);
  ed.cm?.focus();
};
$("#edLang").onchange = (e) => { ed.cm?.setLanguage(e.target.value); edInfo(); ed.cm?.focus(); };
window.addEventListener("beforeunload", (e) => { if (ed.dirty) { e.preventDefault(); e.returnValue = ""; } });

// ------------------------------------------------------------- proyecto
const proj = { data: null, tab: "todo" };

// Markdown mínimo y seguro (se escapa todo antes de dar formato)
function mdToHtml(md) {
  const inline = (t) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  let out = "", list = false;
  for (const raw of md.split("\n")) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,3}) (.*)$/), li = line.match(/^\s*[-*] (.*)$/);
    if (!li && list) { out += "</ul>"; list = false; }
    if (h) out += `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`;
    else if (li) { if (!list) { out += "<ul>"; list = true; } out += `<li>${inline(li[1])}</li>`; }
    else if (line.trim()) out += `<p>${inline(line)}</p>`;
  }
  return out + (list ? "</ul>" : "");
}

Object.assign(SHELLS, {
  project: () => `
    <div class="page-head"><div><h1>Proyecto</h1><p>Lo que te queda por hacer para sacarle todo el partido al panel, ideas para más adelante y el mapa del código.</p></div>
      <button class="btn" id="projReload">${icon("refresh")} Actualizar</button></div>
    <div class="tabs">${[["todo", "Pendientes"], ["ideas", "Ideas"], ["graph", "Mapa del código"]].map(([k, l]) => `<button data-ptab="${k}" class="${proj.tab === k ? "on" : ""}">${l}</button>`).join("")}</div>
    <div id="projBody"><div class="empty">Cargando…</div></div>`,
});

LOADERS.project = async () => {
  $("#projReload").onclick = LOADERS.project;
  $$("[data-ptab]").forEach((b) => (b.onclick = () => { proj.tab = b.dataset.ptab; $$("[data-ptab]").forEach((x) => x.classList.toggle("on", x === b)); renderProject(); }));
  if (!isAdmin()) { $("#projBody").innerHTML = manageBlocked("users"); return; }
  try { proj.data = await api("/api/project"); } catch (e) {
    $("#projBody").innerHTML = `<div class="notice crit">${icon("warn")}<div>${esc(e.message)}</div></div>`; return;
  }
  renderProject();
};

function renderProject() {
  const d = proj.data;
  if (!d) return;
  ({ todo: projTodo, ideas: projIdeas, graph: projGraph })[proj.tab]();
}

function projTodo() {
  const d = proj.data;
  const req = d.checks.filter((c) => c.ok !== null);
  const okN = req.filter((c) => c.ok).length;
  const tasks = d.tasks || [];
  const groups = [...new Set(d.checks.map((c) => c.group))];
  const mark = (c) => c.ok === true ? '<span class="mark ok">✓</span>' : c.ok === false ? '<span class="mark no">!</span>' : '<span class="mark opt">·</span>';
  $("#projBody").innerHTML = `
    <div class="progress"><span class="mono">${okN}/${req.length}</span>${bar((okN / Math.max(req.length, 1)) * 100, 101, 101)}<span class="dim" style="font-size:12.5px">se comprueban solos con el estado real</span></div>
    ${groups.map((g) => `<div class="sec-title" style="margin-top:14px"><h2>${esc(g)}</h2></div>
      <div class="card" style="padding:0">${d.checks.filter((c) => c.group === g).sort((a, b) => (a.ok === true) - (b.ok === true)).map((c) => `
        <div class="check ${c.ok ? "done" : ""}">${mark(c)}<div class="body">
          <div class="title">${esc(c.title)}${c.ok === null ? ' <span class="tag">opcional</span>' : ""}</div>
          ${c.detail ? `<div class="detail">${esc(c.detail)}</div>` : ""}
          ${c.how && c.ok !== true ? `<div class="how" data-copy="${esc(c.how)}" title="Clic para copiar">${esc(c.how)}</div>` : ""}
        </div></div>`).join("")}</div>`).join("")}
    <div class="sec-title"><h2>Mis tareas</h2><span class="dim" style="font-size:12.5px">${tasks.filter((t) => t.done).length}/${tasks.length} hechas</span></div>
    <div class="card" style="padding:0">
      <form class="task" id="taskForm"><input class="input" id="taskText" placeholder="Añadir una tarea… (Enter)" maxlength="300" autocomplete="off"><button class="btn sm primary" type="submit">Añadir</button></form>
      ${tasks.sort((a, b) => a.done - b.done || b.created - a.created).map((t) => `<div class="task ${t.done ? "done" : ""}">
        <input type="checkbox" data-task="${esc(t.id)}" ${t.done ? "checked" : ""}><span class="t">${esc(t.text)}</span>
        <button class="btn sm ghost icon-only" title="Borrar" data-task-del="${esc(t.id)}">${icon("trash")}</button></div>`).join("") || `<div class="empty">Sin tareas propias todavía.</div>`}
    </div>`;
  $("#taskForm").onsubmit = async (e) => {
    e.preventDefault();
    const text = $("#taskText").value.trim();
    if (text && await act("Tarea añadida", () => postJSON("/api/project/task", { text }))) LOADERS.project();
  };
  $("#projBody").onchange = async (e) => {
    const cb = e.target.closest("[data-task]");
    if (cb && await act(cb.checked ? "Hecha" : "Pendiente otra vez", () => postJSON("/api/project/task", { id: cb.dataset.task, done: cb.checked }))) LOADERS.project();
  };
  $("#projBody").onclick = async (e) => {
    const del = e.target.closest("[data-task-del]");
    if (del && await act("Tarea borrada", () => postJSON("/api/project/task", { id: del.dataset.taskDel, delete: true }))) LOADERS.project();
  };
}

function projIdeas() {
  const md = proj.data.ideas;
  $("#projBody").innerHTML = md ? `<div class="card"><div class="md">${mdToHtml(md)}</div></div>
    <p class="dim" style="font-size:12.5px">Se editan en <code>docs/IDEAS.md</code> (puedes hacerlo desde Archivos). Cuando apruebes una, pásala a <code>ROADMAP.md</code>.</p>`
    : `<div class="empty">No se encontró docs/IDEAS.md (¿falta montar ./docs en el compose?).</div>`;
}

function projGraph() {
  const g = proj.data.graph;
  if (!g.available) {
    $("#projBody").innerHTML = `<div class="notice info">${icon("network")}<div><b>Aún no hay mapa del código.</b> En la carpeta del proyecto ejecuta <code>graphify update .</code> (no usa IA ni cuesta nada) y pulsa Actualizar.</div></div>`;
    return;
  }
  $("#projBody").innerHTML = `
    <div class="toolbar"><span class="muted" style="font-size:13px">${g.nodes ?? "?"} piezas · ${g.edges ?? "?"} relaciones · ${g.communities ?? "?"} grupos · generado ${esc(fmtWhen(g.built))}${g.commit ? ` (commit <code class="mono">${esc(g.commit.slice(0, 7))}</code>)` : ""}</span>
      <span class="grow"></span><a class="btn sm" href="/api/project/graph" target="_blank" rel="noopener">Abrir en pestaña nueva ↗</a></div>
    ${g.hubs?.length ? `<div style="margin-bottom:10px">${g.hubs.map((h) => `<span class="tag">${esc(h)}</span>`).join("")}</div>` : ""}
    <iframe class="graph-frame" src="/api/project/graph" sandbox="allow-scripts" referrerpolicy="no-referrer" title="Mapa del código"></iframe>
    <p class="dim" style="font-size:12.5px">Se regenera con <code>graphify update .</code>. Arrastra para moverte, rueda para acercar, clic en un nodo para ver sus relaciones.</p>`;
}
