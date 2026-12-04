"use strict";
// IA: sesiones de Claude Code con Remote Control (para seguir desde el celular o claude.ai/code).
// Abrir una nueva en una carpeta, reabrir una conversación del historial, cerrar y borrar del todo.
// Todo pasa por el ejecutor (/x/ai/...), que lanza tmux como el usuario dueño de ~/.claude.

const ai = { data: null, node: null, filter: "", project: "", timer: null, err: null };
const AI_KIND = { "remote-control": "Remote Control", resume: "Reabierta", "": "tmux" };
const AI_MODES = [["default", "Preguntar antes de cambiar (normal)"], ["acceptEdits", "Aceptar ediciones"], ["auto", "Automático"], ["plan", "Solo planear"]];
const aiShort = (p) => String(p || "").replace(/^\/home\/[^/]+/, "~");

Object.assign(SHELLS, {
  ai: () => `
    <div class="page-head"><div><h1>${icon("spark").replace("<svg", '<svg width="22" height="22" style="vertical-align:-3px;margin-right:6px"')}Claude Code</h1>
      <p id="aiSum">Sesiones con Remote Control: síguelas desde la app de Claude o en claude.ai/code.</p></div>
      <div class="btn-row"><button class="btn primary" id="aiNew">${icon("plus")} Nueva sesión</button><button class="btn" id="aiReload">${icon("refresh")} Actualizar</button></div></div>
    <div id="aiBody"><div class="empty">Cargando…</div></div>`,
});

LOADERS.ai = async () => {
  $("#aiReload").onclick = () => aiLoad(true);
  $("#aiNew").onclick = () => aiNewDialog();
  const blocked = manageBlocked("ai") || needsHost();
  $("#aiNew").disabled = !!blocked;
  if (blocked) { $("#aiBody").innerHTML = blocked; return; }
  if (ai.node !== state.nodeId) Object.assign(ai, { data: null, node: state.nodeId, project: "" });
  await aiLoad(true);
  clearInterval(ai.timer);
  ai.timer = setInterval(() => { if (state.sec !== "ai") { clearInterval(ai.timer); return; } aiLoad(); }, 6000);
};

async function aiLoad(show = false) {
  if (show && !ai.data) $("#aiBody").innerHTML = `<div class="empty">Cargando…</div>`;
  try { ai.data = await apiX("ai/status"); ai.err = null; } catch (e) { ai.err = e.message; }
  if (state.sec !== "ai") return;
  // no repintar mientras se escribe en el buscador (pierde el foco)
  if (!show && document.activeElement?.id === "aiFilter") { aiSummary(); return; }
  aiRender();
}

function aiSummary() {
  const d = ai.data;
  if (!d) return;
  $("#aiSum").innerHTML = `${d.running.length} abierta${d.running.length === 1 ? "" : "s"} · ${d.history.length} conversaciones guardadas · usuario <code>${esc(d.user)}</code>`;
}

function aiRender() {
  const body = $("#aiBody");
  if (!body) return;
  if (ai.err && !ai.data) { body.innerHTML = `<div class="notice crit">${icon("warn")}<div>${esc(ai.err)}</div></div>`; return; }
  const d = ai.data;
  if (!d) return;
  aiSummary();
  const projects = [...new Set(d.history.map((h) => h.cwd).filter(Boolean))].sort();
  const q = ai.filter.toLowerCase();
  const hist = d.history.filter((h) => (!ai.project || h.cwd === ai.project) && match(q, h.title, h.first, h.cwd, h.id));
  body.innerHTML = `
    ${ai.err ? `<div class="notice warn">${icon("warn")}<div>${esc(ai.err)}</div></div>` : ""}
    ${!d.claude ? `<div class="notice crit">${icon("warn")}<div><b>No encuentro Claude Code</b> para <code>${esc(d.user)}</code> (<code>~/.local/bin/claude</code>).</div></div>` : ""}
    <div class="card"><div class="card-title">Abiertas ahora</div>
      ${d.running.length ? d.running.map(aiRunningRow).join("") : `<div class="empty">No hay sesiones abiertas. Pulsa <b>Nueva sesión</b> o reabre una del historial.</div>`}
      <p class="dim" style="font-size:12px;margin:10px 0 0">${icon("phone").replace("<svg", '<svg width="12" height="12" style="vertical-align:-2px"')}
        En el celular: app de Claude → <b>Code</b>, o <a href="https://claude.ai/code" target="_blank" rel="noopener">claude.ai/code</a>.
        Siguen abiertas aunque cierres el panel; se cierran si se apaga el servidor.</p></div>
    <div class="toolbar">
      <label class="search">${icon("search")}<input type="search" id="aiFilter" placeholder="Título, mensaje o carpeta…" value="${esc(ai.filter)}"></label>
      <select class="input" id="aiProject" style="width:auto;max-width:320px"><option value="">Todas las carpetas</option>
        ${projects.map((p) => `<option value="${esc(p)}" ${p === ai.project ? "selected" : ""}>${esc(aiShort(p))}</option>`).join("")}</select>
    </div>
    <div class="card table-wrap"><table class="tbl"><thead><tr><th>Conversación</th><th class="hide-sm">Carpeta</th><th class="hide-sm">Última actividad</th><th class="hide-sm">Mensajes</th><th></th></tr></thead><tbody>
    ${hist.map((h) => `<tr>
      <td><span class="name">${esc(h.title || h.first || h.id)}</span>${h.running ? ` <span class="badge ok">abierta</span>` : ""}
        ${h.title && h.first ? `<div class="dim trunc" style="max-width:min(420px,50vw);font-size:12px">${esc(h.first)}</div>` : ""}
        <div class="dim show-sm" style="font-size:12px">${esc(aiShort(h.cwd) || "")} · ${esc(fmtAgo(h.mtime))}</div></td>
      <td class="hide-sm dim trunc" style="max-width:260px" title="${esc(h.cwd || "")}">${esc(aiShort(h.cwd) || "—")}${h.branch ? ` <span class="tag">${esc(h.branch)}</span>` : ""}</td>
      <td class="dim hide-sm" title="${esc(fmtDate(h.mtime))}">${esc(fmtAgo(h.mtime))}</td>
      <td class="hide-sm dim">${h.messages}${h.size ? ` · ${fmtBytes(h.size)}` : ""}</td>
      <td style="white-space:nowrap;text-align:right">
        <button class="btn sm" data-ai-resume="${esc(h.id)}" ${h.running || !d.claude ? "disabled" : ""}>${icon("play")} Reabrir</button>
        <button class="btn sm danger" data-ai-del="${esc(h.id)}" ${h.running ? "disabled" : ""} title="Borrar del todo">${icon("trash")}</button></td></tr>`).join("")
      || `<tr><td colspan="5" class="empty">${d.history.length ? "Sin resultados" : "Todavía no hay conversaciones guardadas"}</td></tr>`}
    </tbody></table></div>`;
  $("#aiFilter").oninput = (e) => { ai.filter = e.target.value; const pos = e.target.selectionStart; aiRender(); const f = $("#aiFilter"); f.focus(); f.setSelectionRange(pos, pos); };
  $("#aiProject").onchange = (e) => { ai.project = e.target.value; aiRender(); };
  body.onclick = aiClick;
}

function aiRunningRow(s) {
  const dot = s.alive ? "ok" : "warn";
  return `<div class="row" style="flex-wrap:wrap;gap:8px;align-items:center">
    <div style="flex:1;min-width:220px"><span class="state"><span class="dot ${dot}"></span><b>${esc(s.label)}</b></span>
      <span class="tag">${esc(AI_KIND[s.kind] ?? s.kind)}</span>${s.managed ? "" : ` <span class="tag" title="Abierta fuera del panel">externa</span>`}
      <div class="dim" style="font-size:12px">${esc(aiShort(s.cwd))} · ${s.created ? esc(fmtAgo(s.created)) : ""}${s.alive ? "" : " · <b>Claude no está corriendo</b>"}</div></div>
    <div class="btn-row">
      ${s.url ? `<a class="btn sm primary" href="${esc(s.url)}" target="_blank" rel="noopener">${icon("phone")} Abrir en Claude</a>` : ""}
      ${s.url ? `<button class="btn sm ghost" data-copy="${esc(s.url)}">Copiar enlace</button>` : ""}
      <button class="btn sm" data-ai-screen="${esc(s.name)}">${icon("terminal")} Pantalla</button>
      <button class="btn sm danger" data-ai-stop="${esc(s.name)}">${icon("stop")} Cerrar</button></div></div>`;
}

async function aiClick(e) {
  const t = e.target.closest("[data-ai-resume],[data-ai-del],[data-ai-stop],[data-ai-screen]");
  if (!t) return;
  const d = ai.data;
  if (t.dataset.aiScreen) return aiScreen(t.dataset.aiScreen);
  if (t.dataset.aiStop) {
    const s = d.running.find((x) => x.name === t.dataset.aiStop);
    const ok = await dialog({ title: "Cerrar sesión", danger: true, ok: "Cerrar",
      body: `<p>Se cierra <b>${esc(s?.label || t.dataset.aiStop)}</b> y deja de verse en el celular. La conversación queda en el historial para reabrirla.</p>` });
    if (ok && await act("Sesión cerrada", () => apiX("ai/stop", { method: "POST", body: { name: t.dataset.aiStop } }))) aiLoad(true);
    return;
  }
  const h = d.history.find((x) => x.id === (t.dataset.aiResume || t.dataset.aiDel));
  if (!h) return;
  if (t.dataset.aiResume) {
    const name = await dialog({ title: "Reabrir conversación", ok: "Reabrir",
      body: `<p>Se reabre en <code>${esc(aiShort(h.cwd))}</code> con Remote Control. Aparecerá en la app de Claude con este nombre:</p>`,
      input: { value: h.title || "", placeholder: "Nombre de la sesión" } });
    if (name && await act("Conversación reabierta", () => apiX("ai/resume", { method: "POST", body: { id: h.id, name } }))) setTimeout(() => aiLoad(true), 2500);
    return;
  }
  const ok = await dialog({ title: "Borrar conversación", danger: true, ok: "Borrar del todo",
    body: `<p>Se borra <b>${esc(h.title || h.first || h.id)}</b> de este servidor: la transcripción, las copias de archivos que guardó,
      sus tareas y sus líneas del historial de comandos. <b>No se puede deshacer.</b></p>
      <p class="dim" style="font-size:12px">Si la abriste desde el celular, la copia en claude.ai se borra desde allí.</p>` });
  if (!ok) return;
  const r = await act("Conversación borrada", () => apiX("ai/delete", { method: "POST", body: { id: h.id } }));
  if (r) aiLoad(true);
}

async function aiNewDialog() {
  if (!ai.data) return;
  const projects = [...new Set(ai.data.history.map((h) => h.cwd).filter(Boolean))].sort();
  const p = dialog({ title: "Nueva sesión de Claude Code", ok: "Abrir", wide: true, body: `
    <p>Arranca <code>claude remote-control</code> en una carpeta del servidor. Luego la abres desde la app de Claude (Code) o claude.ai/code.</p>
    <label class="field" style="margin-bottom:10px">Carpeta<input class="input" id="aiPath" list="aiPaths" placeholder="/home/usuario/proyecto" value="${esc(ai.project || projects[0] || "")}" autocomplete="off" spellcheck="false"></label>
    <datalist id="aiPaths">${projects.map((x) => `<option value="${esc(x)}">`).join("")}</datalist>
    <label class="field" style="margin-bottom:10px">Nombre (opcional)<input class="input" id="aiName" placeholder="Se usa el nombre de la carpeta" autocomplete="off"></label>
    <label class="field" style="margin-bottom:10px">Permisos<select class="input" id="aiMode">${AI_MODES.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join("")}</select></label>
    <p class="dim" style="font-size:12px">Si es una carpeta en la que nunca usaste Claude, te preguntará si confías en ella: respóndele en <b>Pantalla</b>.</p>` });
  const path = $("#aiPath"), name = $("#aiName"), mode = $("#aiMode");
  path.focus();
  if (!await p) return;
  const body = { path: path.value.trim(), name: name.value.trim() || null, mode: mode.value };
  if (!body.path) return toast("✗ Falta la carpeta", true);
  const r = await act("Sesión abierta", () => apiX("ai/start", { method: "POST", body }));
  if (r) { await new Promise((res) => setTimeout(res, 3000)); await aiLoad(true); aiScreen(r.name); }
}

// Pantalla de la sesión (lo que se ve en su terminal), con unas pocas teclas para responder preguntas.
async function aiScreen(name) {
  const s = ai.data?.running.find((x) => x.name === name);
  const keys = [["Enter", "Enter ⏎"], ["y", "y"], ["n", "n"], ["1", "1"], ["2", "2"], ["Up", "↑"], ["Down", "↓"], ["Escape", "Esc"]];
  const p = dialog({ title: `Pantalla · ${s?.label || name}`, ok: "Cerrar", wide: true, body: `
    <div class="logbox" id="aiScreen" style="white-space:pre;overflow:auto;max-height:60vh">Cargando…</div>
    ${s && !s.managed ? "" : `<div class="btn-row" style="margin-top:10px"><span class="dim" style="font-size:12px">Teclas:</span>
      ${keys.map(([k, l]) => `<button class="btn sm" data-ai-key="${k}">${esc(l)}</button>`).join("")}</div>`}` });
  $("#modalCancel").style.display = "none";
  let open = true;
  const box = $("#aiScreen");
  const load = async () => {
    try {
      const txt = await apiX(`ai/screen?name=${enc(name)}&lines=200`);
      if (!open) return;
      const end = box.scrollTop + box.clientHeight >= box.scrollHeight - 20;
      box.textContent = txt.replace(/\n+$/, "") || "(vacía)";
      if (end) box.scrollTop = box.scrollHeight;
    } catch (e) { if (open) box.textContent = e.message; }
  };
  $$("[data-ai-key]").forEach((b) => (b.onclick = async () => {
    await act(`Tecla ${b.textContent}`, () => apiX("ai/keys", { method: "POST", body: { name, key: b.dataset.aiKey } }));
    setTimeout(load, 600);
  }));
  await load();
  box.scrollTop = box.scrollHeight;
  const t = setInterval(load, 2000);
  await p;
  open = false;
  clearInterval(t);
  $("#modalCancel").style.display = "";
  aiLoad();
}
