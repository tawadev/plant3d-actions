// Plant 3D Actions: buttons and forms that call the bridge tools directly.
// No Claude API and no API key: every request goes from this page to the local backend to Plant 3D.
import { HOSTED, waitForConnector } from "./api.js";
import { startLive } from "./live.js";

// Readable column titles for result tables (and the CSV header).
const COLS = {
  handle: "Handle", type: "Type", ShortDescription: "Description", PartFamilyLongDesc: "Long description",
  LineNumberTag: "Line number", center: "Position", rowId: "Row", class: "Class", style: "Style", kind: "Kind",
  vertices: "Vertices", part: "Part", drawing: "Drawing", path: "Path", Spec: "Spec", Size: "Size", Tag: "Tag",
};
function colLabel(c) {
  if (COLS[c]) return COLS[c];
  const words = String(c).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1).replace(/ ([A-Z])(?=[a-z])/g, (m, x) => " " + x.toLowerCase());
}
const isNumeric = (v) => typeof v === "number" || (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "number"));

const $ = (id) => document.getElementById(id);
const resultEl = $("result");
let busy = false;
await waitForConnector();
const refreshLive = startLive($("live"), () => !busy);

const cfg = await fetch("/api/config").then((r) => r.json());
if (!cfg.hasApiKey && !HOSTED) {
  $("chatlink").textContent = "Chat (needs API key)";
  if (new URLSearchParams(location.search).has("nokey"))
    showBanner("The chat needs an Anthropic API key, so you are on the Actions page, which works without one.");
}
const tools = await fetch("/api/tools").then((r) => r.json());
const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

let stylesCache = null;
const LABELS = {
  p3d_status: "Connection status", p3d_project_info: "Project drawings", p3d_pid_list_objects: "P&ID objects",
  p3d_pid_list_styles: "P&ID styles", p3d_pid_line_connections: "P&ID line connections", p3d_model_list_parts: "3D parts",
  p3d_get_properties: "Get properties", p3d_set_properties: "Set properties", p3d_list_specs: "Pipe specs",
  p3d_spec_sizes: "Spec sizes", p3d_route_pipe: "Route pipe", p3d_pid_place_asset: "Place P&ID symbol",
  p3d_pid_draw_line: "Draw P&ID line", p3d_zoom: "Zoom", p3d_export_exchange: "Export for Revit", p3d_list_connection_points: "Connection points", p3d_route_between: "Route between points", p3d_run_command: "Run command", p3d_sdk_inspect_type: "Inspect SDK type",
};
// Tools whose className/styleName fields become dropdowns (see makeStylePicker).
const STYLE_TOOLS = { p3d_pid_place_asset: "symbol", p3d_pid_draw_line: "line" };
const label = (name) => LABELS[name] || name.replace(/^p3d_/, "").replace(/_/g, " ");

// ------------------------------------------------------------ quick actions
const QUICK = [
  { title: "Connection status", sub: "Product, drawing, project", run: () => runTool("p3d_status", {}) },
  { title: "Project drawings", sub: "All parts and drawings", run: () => runTool("p3d_project_info", {}, { pick: projectDrawings }) },
  { title: "P&ID drawings", sub: "Drawings in the P&ID part", run: () => runTool("p3d_project_info", {}, { title: "P&ID drawings", pick: (r) => projectDrawings(r).filter((d) => /pnid|p&id/i.test(d.part)) }) },
  { title: "P&ID objects", sub: "Assets and lines in this P&ID", run: () => runTool("p3d_pid_list_objects", { limit: 2000 }) },
  { title: "3D parts", sub: "Pipe, fittings, valves", run: () => runTool("p3d_model_list_parts", { limit: 2000 }) },
  { title: "Line list", sub: "From the open 3D model, CSV", run: () => runTool("p3d_model_list_parts", { limit: 2000 }, { title: "Line list", pick: lineList }) },
  { title: "Pipe specs", sub: "Specs in this project", run: () => runTool("p3d_list_specs", {}) },
  { title: "Zoom extents", sub: "Fit the drawing on screen", run: () => runTool("p3d_zoom", {}) },
  { title: "3D model", sub: "Pipes, equipment, nozzles, steel", run: () => show3D("3D model") },
  { title: "Connect points", sub: "Route a pipe from A to B", run: () => { location.href = "route.html"; } },
];
for (const q of QUICK) {
  const b = document.createElement("button");
  b.type = "button";
  b.innerHTML = `<span></span><small></small>`;
  b.querySelector("span").textContent = q.title;
  b.querySelector("small").textContent = q.sub;
  b.onclick = q.run;
  $("quick").appendChild(b);
}

function projectDrawings(r) {
  const rows = [];
  for (const p of r.parts || []) for (const d of p.drawings || []) rows.push({ part: p.part, drawing: d.split(/[\\/]/).pop(), path: d });
  return rows;
}
// One row per line number: specs, sizes and part counts, from the parts in the open 3D drawing.
function lineList(r) {
  const lines = new Map();
  for (const p of r.parts || []) {
    const key = p.LineNumberTag || "(no line number)";
    const l = lines.get(key) || { line: key, specs: new Set(), sizes: new Set(), pipes: 0, parts: 0 };
    if (p.Spec) l.specs.add(p.Spec);
    if (p.Size) l.sizes.add(p.Size);
    l.parts++;
    if (/pipe$/i.test(p.type || "")) l.pipes++;
    lines.set(key, l);
  }
  return [...lines.values()]
    .sort((a, b) => a.line.localeCompare(b.line, undefined, { numeric: true }))
    .map((l) => ({ line: l.line, spec: [...l.specs].join(", "), sizes: [...l.sizes].join(", "), pipes: l.pipes, parts: l.parts }));
}

// ------------------------------------------------------------ all tools: forms built from each tool's schema
for (const t of tools) {
  const card = document.createElement("details");
  card.className = "card";
  card.innerHTML = `<summary><span></span><span class="tag"></span></summary><form><p class="desc"></p></form>`;
  card.querySelector("summary span").textContent = label(t.name);
  const tag = card.querySelector(".tag");
  tag.textContent = t.write ? "changes drawing" : "read only";
  if (t.write) tag.classList.add("write");
  card.querySelector(".desc").textContent = t.description;
  const form = card.querySelector("form");
  const props = t.input_schema.properties || {};
  const required = new Set(t.input_schema.required || []);
  const getters = {};
  const stylePicker = STYLE_TOOLS[t.name] && props.className && props.styleName ? makeStylePicker(t.name, props, card) : null;
  for (const [key, s] of Object.entries(props)) {
    if (stylePicker && (key === "className" || key === "styleName")) {
      if (key === "className") { form.appendChild(stylePicker.el); Object.assign(getters, stylePicker.getters); }
      continue;
    }
    const f = makeField(key, s, required.has(key));
    getters[key] = f.get;
    form.appendChild(f.el);
  }
  const run = document.createElement("button");
  run.className = "run";
  run.textContent = "Run";
  form.appendChild(run);
  form.onsubmit = (e) => {
    e.preventDefault();
    try {
      const args = {};
      for (const [k, get] of Object.entries(getters)) {
        const v = get();
        if (v !== undefined) args[k] = v;
      }
      runTool(t.name, args);
    } catch (err) {
      showError(label(t.name), err.message);
    }
  };
  $("tools").appendChild(card);
}

// ------------------------------------------------------------ P&ID class + style dropdowns
// Filled from the styles loaded in the open P&ID drawing (p3d_pid_list_styles), so only
// classes and styles that can actually be placed are offered.
async function loadStyles(force) {
  if (stylesCache && !force) return stylesCache;
  const res = await fetch("/api/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "p3d_pid_list_styles", args: {} }),
  }).then((r) => r.json());
  if (!res.ok) throw new Error(res.error);
  stylesCache = (res.result.styles || []).filter((x) => x.class && x.name);
  return stylesCache;
}
const isLineStyle = (st) => /line/i.test(st.type || "") || /lines?$/i.test(st.class);

function makeStylePicker(toolName, props, card) {
  const kind = STYLE_TOOLS[toolName];
  const el = document.createElement("div");
  el.className = "picker";
  el.innerHTML = `
    <label class="field"><span>class name *</span><select class="cls"></select></label>
    <label class="field"><span>style name</span><select class="sty"></select></label>
    <div class="pickrow"><span class="hint status"></span><button type="button" class="reload" title="Reload styles from the open P&amp;ID drawing">Reload</button></div>`;
  const cls = el.querySelector(".cls"), sty = el.querySelector(".sty"), status = el.querySelector(".status");
  let mine = [];

  const fillStyles = () => {
    sty.innerHTML = "";
    sty.add(new Option("(first style of this class)", ""));
    for (const st of mine.filter((x) => x.class === cls.value).sort((a, b) => a.name.localeCompare(b.name)))
      sty.add(new Option(st.description && st.description !== st.name ? `${st.name} – ${st.description}` : st.name, st.name));
  };
  async function load(force) {
    status.textContent = "Loading styles from the open P&ID…";
    cls.disabled = sty.disabled = true;
    try {
      const all = await loadStyles(force);
      mine = all.filter((st) => (kind === "line" ? isLineStyle(st) : !isLineStyle(st)));
      const prev = cls.value || props.className.default || "";
      cls.innerHTML = "";
      const classes = [...new Set(mine.map((x) => x.class))].sort();
      for (const c of classes) cls.add(new Option(`${c} (${mine.filter((x) => x.class === c).length})`, c));
      if (classes.includes(prev)) cls.value = prev;
      fillStyles();
      status.textContent = classes.length
        ? `${classes.length} classes, ${mine.length} ${kind} styles loaded in this drawing.`
        : `No ${kind} styles are loaded in this drawing. Place one from the tool palette first.`;
      cls.disabled = sty.disabled = !classes.length;
    } catch (e) {
      cls.innerHTML = sty.innerHTML = "";
      status.textContent = `Could not read styles: ${e.message}`;
    }
  }
  cls.onchange = fillStyles;
  el.querySelector(".reload").onclick = () => load(true);
  card.addEventListener("toggle", () => { if (card.open && !mine.length) load(false); });

  return {
    el,
    getters: {
      className: () => {
        if (!cls.value) throw new Error("Pick a class name. Open a P&ID drawing and press Reload if the list is empty.");
        return cls.value;
      },
      styleName: () => sty.value || undefined,
    },
  };
}

function makeField(key, s, required) {
  const el = document.createElement("label");
  el.className = "field";
  const caption = `${colLabel(key)}${required ? " *" : ""}`;
  const hint = (text) => { const h = document.createElement("span"); h.className = "hint"; h.textContent = text; return h; };
  const title = document.createElement("span");
  title.textContent = caption;
  let input, get;

  if (s.type === "boolean") {
    el.className = "field check";
    input = Object.assign(document.createElement("input"), { type: "checkbox", checked: Boolean(s.default) });
    el.append(input, title);
    get = () => input.checked;
    if (s.description) el.append(hint(s.description));
    return { el, get };
  }
  if (s.enum) {
    input = document.createElement("select");
    for (const v of s.enum) input.add(new Option(v, v));
    if (s.default) input.value = s.default;
    get = () => input.value;
  } else if (s.type === "number" || s.type === "integer") {
    input = Object.assign(document.createElement("input"), { type: "number", step: s.type === "integer" ? "1" : "any" });
    if (s.default !== undefined) input.value = s.default;
    get = () => (input.value === "" ? undefined : Number(input.value));
  } else if (s.type === "array" && s.items?.type === "array") {
    // list of points: one "x, y, z" per line
    input = Object.assign(document.createElement("textarea"), { placeholder: "0, 0, 0\n0, 1000, 0\n500, 1000, 0" });
    get = () => {
      const pts = input.value.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => l.split(/[\s,;]+/).filter(Boolean).map(Number));
      if (pts.some((p) => p.some(Number.isNaN))) throw new Error(`${name}: every line must be numbers like "0, 1000, 0".`);
      return pts.length ? pts : undefined;
    };
    el.append(title, input, hint("One point per line: x, y, z"));
    return { el, get };
  } else if (s.type === "array" && s.items?.type === "number") {
    input = Object.assign(document.createElement("input"), { type: "text", placeholder: "x, y, z" });
    get = () => {
      if (!input.value.trim()) return undefined;
      const p = input.value.split(/[\s,;]+/).filter(Boolean).map(Number);
      if (p.some(Number.isNaN)) throw new Error(`${name}: use numbers like "100, 200, 0".`);
      return p;
    };
  } else if (s.type === "array") {
    input = Object.assign(document.createElement("textarea"), { placeholder: "One per line" });
    get = () => { const v = input.value.split("\n").map((l) => l.trim()).filter(Boolean); return v.length ? v : undefined; };
    el.append(title, input, hint(s.description || "One per line"));
    return { el, get };
  } else if (s.type === "object") {
    input = Object.assign(document.createElement("textarea"), { placeholder: "Tag = P-101\nManufacturer = ACME" });
    get = () => {
      const o = {};
      for (const l of input.value.split("\n")) {
        if (!l.trim()) continue;
        const i = l.indexOf("=");
        if (i < 0) throw new Error(`${name}: write each line as Name = Value.`);
        o[l.slice(0, i).trim()] = l.slice(i + 1).trim();
      }
      return Object.keys(o).length ? o : undefined;
    };
    el.append(title, input, hint("One property per line: Name = Value"));
    return { el, get };
  } else {
    input = Object.assign(document.createElement("input"), { type: "text" });
    if (s.default !== undefined) input.value = s.default;
    get = () => (input.value.trim() === "" ? undefined : input.value.trim());
  }
  el.append(title, input);
  if (s.description) el.append(hint(s.description));
  return { el, get };
}

// ------------------------------------------------------------ running a tool
async function confirmWrite(name, args) {
  const dlg = $("confirm");
  $("cname").textContent = label(name);
  $("cargs").textContent = Object.entries(args).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n") || "(no inputs)";
  dlg.returnValue = "";
  dlg.showModal();
  await new Promise((r) => dlg.addEventListener("close", r, { once: true }));
  return dlg.returnValue === "ok";
}

async function runTool(name, args, view = {}) {
  if (busy) return;
  const t = byName[name];
  if (t.write && !(await confirmWrite(name, args))) return;
  busy = true;
  document.body.style.cursor = "progress";
  dropViewer();
  resultEl.className = "result";
  resultEl.innerHTML = `<p class="meta">Running ${esc(view.title || label(name))}…</p>`;
  if (matchMedia("(max-width: 820px)").matches) resultEl.scrollIntoView({ behavior: "smooth" });
  try {
    const res = await fetch("/api/tool", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, args, confirmed: t.write ? true : undefined }),
    }).then((r) => r.json());
    lastRun = { name, args, result: res.ok ? res.result : null };
    if (!res.ok) showError(view.title || label(name), res.error);
    else showResult(view.title || label(name), res.result, view.pick);
  } catch (err) {
    showError(label(name), `Could not reach the ${HOSTED ? "Plant 3D plugin on this PC" : "local server"}: ${err.message}`);
  } finally {
    busy = false;
    document.body.style.cursor = "";
    refreshLive();
  }
}

// ------------------------------------------------------------ 3D model view
// viewer3d.js (and Three.js) load only when a 3D view is first opened.
const GEOMETRY_TOOLS = new Set(["p3d_model_list_parts", "p3d_model_extents", "p3d_list_connection_points", "p3d_plan_route"]);
let lastRun = null;
let viewer = null;
function dropViewer() { viewer?.dispose(); viewer = null; }

async function show3D(title, run = null) {
  if (busy) return;
  busy = true;
  dropViewer();
  resultEl.className = "result";
  resultEl.innerHTML = `<div class="head"><strong></strong><span class="btns"></span></div><p class="meta">Reading the model from Plant 3D…</p><div class="v3d-host"></div><p class="v3d-stats"></p>`;
  resultEl.querySelector("strong").textContent = title === "3D model" ? title : `${title} in 3D`;
  if (run) {
    const back = Object.assign(document.createElement("button"), { type: "button", textContent: "Back to table" });
    back.onclick = () => showResult(title, run.result);
    resultEl.querySelector(".btns").append(back);
  }
  try {
    const mod = await import("./viewer3d.js");
    const tool = (name, args) => fetch("/api/tool", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, args }) })
      .then((r) => r.json()).then((r) => { if (!r.ok) throw new Error(r.error); return r.result; });
    let data = await mod.loadModelData(tool);
    // What to bring forward: a planned route, or the handles the table listed.
    let route = null, highlight = [];
    if (run?.name === "p3d_plan_route" && run.result?.points) route = run.result;
    const host = resultEl.querySelector(".v3d-host");
    resultEl.querySelector(".meta").remove();
    const statsEl = resultEl.querySelector(".v3d-stats");
    const describe = (st) => statsEl.textContent =
      `${st.pipes} pipes, ${st.fittings} fittings, ${st.equipment} equipment, ${st.other} other objects. ` +
      "A schematic built from part ports and bounding boxes: pipes are true size and position; equipment is shaped from its bounding box; steel and other objects are boxes.";
    viewer = mod.createViewer(host, {
      onPick: (meta, btns) => zoomButton(meta, btns),
      onRefresh: async () => {
        data = await mod.loadModelData(tool);
        describe(mod.buildModelScene(viewer, { ...data, route, highlight, keepCamera: true }));
      },
    });
    describe(mod.buildModelScene(viewer, { ...data, route, highlight }));
  } catch (e) {
    showError(title, e.message);
  } finally {
    busy = false;
  }
}

function zoomButton(meta, btns) {
  if (!meta?.handle || !btns) return;
  const b = Object.assign(document.createElement("button"), { type: "button", textContent: "Zoom in Plant 3D" });
  b.onclick = () => zoomTo(meta.handle);
  btns.append(b);
}

// ------------------------------------------------------------ result display
function showError(title, message) {
  dropViewer();
  resultEl.className = "result err";
  resultEl.innerHTML = `<div class="head"><strong></strong></div><p></p>`;
  resultEl.querySelector("strong").textContent = `${title} failed`;
  resultEl.querySelector("p").textContent = message;
}

// Find the main list in a result: the result itself, or its first array-of-objects property.
function findRows(r) {
  if (Array.isArray(r)) return r.map((x) => (typeof x === "object" && x !== null ? x : { value: x }));
  if (r && typeof r === "object") {
    for (const [k, v] of Object.entries(r)) {
      if (Array.isArray(v) && v.length && v.every((x) => typeof x === "object" && x !== null)) return v;
      if (Array.isArray(v) && v.length && v.every((x) => typeof x !== "object")) return v.map((x) => ({ [k.replace(/s$/, "")]: x }));
    }
  }
  return null;
}

function showResult(title, result, pick) {
  const rows = pick ? pick(result) : findRows(result);
  dropViewer();
  resultEl.className = "result";
  resultEl.innerHTML = "";
  const head = document.createElement("div");
  head.className = "head";
  head.innerHTML = `<strong></strong><span class="btns"></span>`;
  head.querySelector("strong").textContent = title;
  resultEl.appendChild(head);
  const btns = head.querySelector(".btns");
  // Results with coordinates can be seen in the 3D model view.
  if (lastRun && GEOMETRY_TOOLS.has(lastRun.name)) {
    const b3 = Object.assign(document.createElement("button"), { type: "button", textContent: "View in 3D" });
    const run = lastRun;
    b3.onclick = () => show3D(title, run);
    btns.append(b3, " ");
  }

  if (rows && rows.length) {
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    const meta = document.createElement("p");
    meta.className = "meta";
    const extra = !pick && result && typeof result === "object" && !Array.isArray(result)
      ? Object.entries(result).filter(([, v]) => typeof v !== "object").map(([k, v]) => `${colLabel(k).toLowerCase()} ${v}`).join(", ")
      : "";
    meta.textContent = `${rows.length} ${rows.length === 1 ? "row" : "rows"}${extra ? " (" + extra + ")" : ""}`;
    const filter = Object.assign(document.createElement("input"), { className: "filter", placeholder: "Filter rows" });
    const csv = Object.assign(document.createElement("button"), { type: "button", textContent: "Download CSV" });
    csv.onclick = () => download(`${title.replace(/\W+/g, "-").toLowerCase()}.csv`, toCsv(cols, rows));
    btns.append(filter, " ", csv);
    resultEl.appendChild(meta);
    const wrap = document.createElement("div");
    wrap.className = "tablewrap";
    const table = document.createElement("table");
    table.innerHTML = `<thead><tr>${cols.map((c) => `<th scope="col">${esc(colLabel(c))}</th>`).join("")}</tr></thead><tbody></tbody>`;
    const tbody = table.querySelector("tbody");
    for (const r of rows) {
      const tr = document.createElement("tr");
      for (const c of cols) {
        const td = document.createElement("td");
        td.textContent = cell(r[c]);
        if (isNumeric(r[c])) td.className = "num";
        // Handles get a Zoom button that shows the object in Plant 3D.
        if (c === "handle" && r[c]) {
          td.className = "handle";
          const z = Object.assign(document.createElement("button"), { type: "button", className: "zoom", textContent: "Zoom", title: "Zoom to this object in Plant 3D" });
          z.onclick = () => zoomTo(r[c]);
          td.append(" ", z);
        }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    filter.oninput = () => {
      const q = filter.value.toLowerCase();
      for (const tr of tbody.rows) tr.hidden = q && !tr.textContent.toLowerCase().includes(q);
    };
    wrap.appendChild(table);
    resultEl.appendChild(wrap);
  }

  const raw = document.createElement(rows && rows.length ? "details" : "div");
  raw.innerHTML = rows && rows.length ? "<summary>Raw result</summary><pre></pre>" : "<pre></pre>";
  raw.querySelector("pre").textContent = JSON.stringify(result, null, 2);
  resultEl.appendChild(raw);
}

// Zoom straight to an object without replacing the table being looked at.
async function zoomTo(handle) {
  const res = await fetch("/api/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "p3d_zoom", args: { handles: [handle] } }),
  }).then((r) => r.json()).catch((e) => ({ ok: false, error: e.message }));
  if (!res.ok) showBanner(`Zoom failed: ${res.error}`);
}

function cell(v) {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v) && v.every((x) => typeof x === "number")) return v.map((x) => Math.round(x * 1000) / 1000).join(", ");
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}
function toCsv(cols, rows) {
  const q = (s) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return "﻿" + [cols.map((c) => q(colLabel(c))).join(","), ...rows.map((r) => cols.map((c) => q(cell(r[c]))).join(","))].join("\r\n");
}
function download(name, text) {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([text], { type: "text/csv" })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]); }
function showBanner(t) { const b = $("banner"); b.textContent = t; b.hidden = false; }
