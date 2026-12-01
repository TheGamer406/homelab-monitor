// Editor de archivos del panel: CodeMirror 6 + modo Vim (opcional).
// Se empaqueta con `npm run build` en app/static/vendor/editor.js y expone window.HMEditor.
import { EditorView, basicSetup } from "codemirror";
import { EditorState, Compartment } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { StreamLanguage } from "@codemirror/language";
import { oneDark } from "@codemirror/theme-one-dark";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { json } from "@codemirror/lang-json";
import { yaml } from "@codemirror/lang-yaml";
import { markdown } from "@codemirror/lang-markdown";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { nginx } from "@codemirror/legacy-modes/mode/nginx";
import { sql } from "@codemirror/legacy-modes/mode/sql";
import { lua } from "@codemirror/legacy-modes/mode/lua";
import { go } from "@codemirror/legacy-modes/mode/go";
import { rust } from "@codemirror/legacy-modes/mode/rust";
import { vim, Vim, getCM } from "@replit/codemirror-vim";

const legacy = (m) => StreamLanguage.define(m);
const LANGS = {
  javascript: () => javascript(), typescript: () => javascript({ typescript: true }), python: () => python(),
  json: () => json(), yaml: () => yaml(), markdown: () => markdown(), css: () => css(), html: () => html(),
  shell: () => legacy(shell), env: () => legacy(properties), ini: () => legacy(properties), toml: () => legacy(toml),
  dockerfile: () => legacy(dockerFile), nginx: () => legacy(nginx), sql: () => legacy(sql), lua: () => legacy(lua),
  go: () => legacy(go), rust: () => legacy(rust), text: () => [],
};

export function detectLanguage(name) {
  const n = name.toLowerCase();
  const base = n.split("/").pop();
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === ".env" || base.startsWith(".env.") || base.endsWith(".env")) return "env";
  if (base.includes("nginx") && base.endsWith(".conf")) return "nginx";
  const ext = base.includes(".") ? base.split(".").pop() : "";
  return ({
    js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript", ts: "typescript", tsx: "typescript",
    py: "python", json: "json", yml: "yaml", yaml: "yaml", md: "markdown", css: "css", html: "html", htm: "html",
    sh: "shell", bash: "shell", zsh: "shell", bashrc: "shell", profile: "shell", ini: "ini", conf: "ini", cfg: "ini",
    properties: "ini", service: "ini", toml: "toml", sql: "sql", lua: "lua", go: "go", rs: "rust",
  })[ext] || (["bashrc", ".bashrc", ".profile", ".zshrc"].includes(base) ? "shell" : "text");
}

// :w :q :wq :x llaman al editor activo
let active = null;
Vim.defineEx("write", "w", () => active?.opts.onSave?.());
Vim.defineEx("quit", "q", () => active?.opts.onQuit?.(false));
Vim.defineEx("wq", "wq", async () => { if (await active?.opts.onSave?.()) active?.opts.onQuit?.(true); });
Vim.defineEx("xit", "x", async () => { if (await active?.opts.onSave?.()) active?.opts.onQuit?.(true); });

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "13.5px", backgroundColor: "#0b0f14" },
  ".cm-scroller": { fontFamily: 'ui-monospace, "JetBrains Mono", "SF Mono", Menlo, Consolas, monospace', lineHeight: "1.55" },
  ".cm-gutters": { backgroundColor: "#0b0f14", borderRight: "1px solid #212b37" },
  ".cm-panels": { backgroundColor: "#121921", color: "#e6edf3" },
  ".cm-vim-panel": { padding: "4px 8px", fontFamily: "ui-monospace, monospace" },
  ".cm-vim-panel input": { color: "#e6edf3" },
});

export function create(parent, opts) {
  const vimC = new Compartment(), langC = new Compartment(), wrapC = new Compartment();
  const lang = opts.language || detectLanguage(opts.filename || "");
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: opts.doc || "",
      extensions: [
        vimC.of(opts.vim ? vim({ status: true }) : []),   // vim() debe ir antes del resto de keymaps
        basicSetup,
        keymap.of([indentWithTab, { key: "Mod-s", preventDefault: true, run: () => { opts.onSave?.(); return true; } }]),
        langC.of((LANGS[lang] || LANGS.text)()),
        wrapC.of(opts.wrap ? EditorView.lineWrapping : []),
        oneDark, theme,
        EditorState.readOnly.of(!!opts.readOnly),
        EditorView.updateListener.of((u) => u.docChanged && opts.onChange?.()),
      ],
    }),
  });
  const ed = {
    view, opts, language: lang,
    getValue: () => view.state.doc.toString(),
    setVim: (on) => view.dispatch({ effects: vimC.reconfigure(on ? vim({ status: true }) : []) }),
    setWrap: (on) => view.dispatch({ effects: wrapC.reconfigure(on ? EditorView.lineWrapping : []) }),
    setLanguage: (l) => { ed.language = l; view.dispatch({ effects: langC.reconfigure((LANGS[l] || LANGS.text)()) }); },
    vimMode: () => getCM(view)?.state?.vim?.insertMode ? "INSERTAR" : getCM(view)?.state?.vim?.visualMode ? "VISUAL" : "NORMAL",
    focus: () => view.focus(),
    destroy: () => { if (active === ed) active = null; view.destroy(); },
  };
  active = ed;
  return ed;
}

export const languages = Object.keys(LANGS);
window.HMEditor = { create, detectLanguage, languages };
