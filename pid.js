// P&ID: one of the project's P&ID drawings shown flat on a reference grid, its objects (equipment,
// lines, valves, instruments ...) in a list, and the chosen object's properties in a pane, editable.
// On the drawing open in Plant 3D you can also move objects, draw lines and place symbols; Plant 3D
// makes each change with its own P&ID logic (connections, nozzles, flow arrows) and the drawing is
// read again. Reads p3d_pid_snapshot; properties go through p3d_part_properties /
// p3d_set_part_properties (domain PnId); edits through p3d_pid_move / _draw_line / _place_asset / _erase.
import { HOSTED, waitForConnector } from "./api.js";
import { startLive } from "./live.js";
import { createPidView } from "./pidview.js";
import { createPartPanel } from "./partpanel.js";
import { createToolPalette } from "./toolpalette.js";
import { createPdfImport } from "./pdfimport.js";

const $ = (id) => document.getElementById(id);
let busy = false;
await waitForConnector();
const refreshLive = startLive($("live"), () => !busy);

fetch("/api/config").then((r) => r.json()).then((cfg) => {
  if (!cfg.hasApiKey && !HOSTED) $("chatlink").textContent = "Chat (needs API key)";
  pdfImport.setAvailable(cfg.hasApiKey && !HOSTED);     // reading a PDF spends the API key: local page only
}).catch(() => {});

async function tool(name, args = {}, write = false) {
  const r = await fetch("/api/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, args, confirmed: write }),
  }).then((x) => x.json());
  if (!r.ok) throw new Error(r.error || "Request failed");
  return r.result;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fileName = (p) => String(p || "").split(/[\\/]/).pop();
const byText = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });
const STORE = "p3d.pid.";
const remember = (k, v) => { try { localStorage.setItem(STORE + k, v); } catch {} };
const recall = (k) => { try { return localStorage.getItem(STORE + k); } catch { return null; } };

/** The kinds of P&ID object, in list order. */
const KINDS = [
  ["Equipment", "Equipment"],
  ["PipeLines", "Process lines"],
  ["InLineAssets", "Valves and inline"],
  ["Instrumentation", "Instruments"],
  ["Nozzles", "Nozzles"],
  ["SignalLines", "Signal lines"],
  ["NonEngineeringItems", "Other items"],
  ["Other", "Other"],
];
const kindName = (c) => (KINDS.find(([k]) => k === c) || KINDS.at(-1))[1];
/** "GateValve" -> "Gate valve" */
const className = (c) => String(c || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (x) => x.toUpperCase())
  .replace(/ ([A-Z])(?=[a-z])/g, (m, x) => " " + x.toLowerCase());
const hasTag = (o) => o.tag && !o.tag.includes("?");
const label = (o) => (hasTag(o) ? o.tag : o.lineNumber || className(o.class));
const detail = (o) => [hasTag(o) || o.lineNumber ? className(o.class) : "", o.lineNumber && hasTag(o) ? o.lineNumber : "",
  o.size, o.spec, o.description].filter(Boolean).join(" · ");

let drawings = [];      // full paths of the project's P&ID drawings
let active = "";        // the drawing open in Plant 3D, file name
let snap = null;        // p3d_pid_snapshot of the shown drawing
let chosen = -1;        // index into snap.objects
let palette = null;     // p3d_pid_palette for the open drawing
let picked = null;      // the tool palette tool last clicked: { style, kind }
let undo = [];          // changes made on this page, last first: { kind: "move" | "add" | "reshape", handle, dx, dy, vertices, what }

const view = createPidView($("view"), {
  onPick: (i) => choose(i, { from: "view" }),
  label: (i) => { const o = snap?.objects?.[i]; return o ? `${label(o)}\n${detail(o)}` : ""; },
  canEdit: () => editable() && !busy,
  onMove: (i, dx, dy) => moveObject(i, dx, dy),
  onReshape: (i, vertices) => reshapeLine(i, vertices),
  onLine: (points) => drawLine(points),
  onPlace: (point, rot) => placeSymbol(point, rot),
  onCursor: (p) => showCursor(p),
  onDraft: (text) => hint(text),
  onEscape: () => setMode("select"),
  onRotate: (deg) => { rotation = deg; $("rotate").textContent = `Rotation: ${deg}°`; },
});
$("view").querySelector(".placeholder")?.remove();
$("fit").onclick = () => view.fit();

// Plant 3D's own tool palette: a click on a tool draws with its style.
const tools = createToolPalette($("toolPalette"), {
  read: (group) => tool("p3d_pid_tool_palette", group ? { group } : {}),
  remember, recall,
  onPick: async (t, paletteName) => {
    if (!editable()) return;
    if (!palette || palette.drawing !== snap?.path)
      try { palette = { ...(await tool("p3d_pid_palette", { drawing: snap.path })), drawing: snap.path }; } catch { /* kind from the tab below */ }
    const known = palette?.styles?.find((s) => s.name === t.style);
    const kind = known ? known.kind : /line/i.test(paletteName) ? "line" : "asset";
    picked = { style: t.style, kind };
    remember(`style.${kind}`, t.style);
    setMode(kind === "line" ? "line" : "symbol");
    hint(kind === "line" ? `${t.name}: click where the line starts.` : `${t.name}: click to place it. R turns it.`);
  },
});

// "Import PDF": Claude reads a P&ID sheet, the user reviews it, then it is drawn in the open drawing.
const pdfImport = createPdfImport({
  button: $("pdfOpen"),
  dialog: $("pdfDialog"),
  tool,
  context: () => ({
    snap,
    editable,
    unitsPerInch: inches(),
    step: $("gridSnap").checked && Number($("gridStep").value) > 0 ? Number($("gridStep").value) * inches() : 0,
    reload: () => load({ keepView: true }),
  }),
});

const parts = createPartPanel(
  { props: $("props"), propsMeta: $("propsMeta"), propsPane: $("propsPanel") },
  { tool, onFocus: () => {}, onSaved: () => load({ keepView: true }), refreshLive: () => refreshLive() },
  { domain: "PnId" });

// ------------------------------------------------------------ the object list
function renderList() {
  const objs = snap?.objects || [];
  const q = $("objFilter").value.trim().toLowerCase();
  const kind = $("objKind").value;
  const shown = objs.map((o, i) => ({ o, i }))
    .filter(({ o }) => (!kind || o.category === kind) && (!q || [label(o), detail(o), o.class, o.handle].join(" ").toLowerCase().includes(q)));
  const html = [];
  for (const [k] of KINDS) {
    const group = shown.filter(({ o }) => (KINDS.some(([x]) => x === o.category) ? o.category : "Other") === k)
      .sort((a, b) => byText(label(a.o), label(b.o)));
    if (!group.length) continue;
    html.push(`<li class="pid-group">${esc(kindName(k))} <span>${group.length}</span></li>`);
    for (const { o, i } of group)
      html.push(`<li><button type="button" data-i="${i}" aria-pressed="${i === chosen}">
        <span class="eq-top"><strong>${esc(label(o))}</strong>${o.rowId ? "" : `<span class="chip missing" title="Not in the P&amp;ID database">no record</span>`}</span>
        <span class="sub">${esc(detail(o) || className(o.class))}</span></button></li>`);
  }
  $("objList").innerHTML = html.join("") ||
    `<li class="meta">${objs.length ? "Nothing matches the filter." : snap ? "No P&amp;ID objects in this drawing." : ""}</li>`;
  for (const b of $("objList").querySelectorAll("button[data-i]")) b.onclick = () => choose(Number(b.dataset.i), { from: "list" });
}

function renderKinds() {
  const objs = snap?.objects || [];
  const keep = $("objKind").value;
  $("objKind").innerHTML = `<option value="">All kinds (${objs.length})</option>` + KINDS
    .map(([k, name]) => [k, name, objs.filter((o) => (o.category || "Other") === k).length])
    .filter(([, , n]) => n).map(([k, name, n]) => `<option value="${k}">${esc(name)} (${n})</option>`).join("");
  $("objKind").value = [...$("objKind").options].some((o) => o.value === keep) ? keep : "";
}

$("objFilter").oninput = renderList;
$("objKind").onchange = renderList;

// ------------------------------------------------------------ choosing an object
function choose(i, { from } = {}) {
  const o = snap?.objects?.[i];
  if (!o) {
    if (from === "view" && chosen >= 0 && parts.clear()) { chosen = -1; noSelection(); }
    return;
  }
  if (o.rowId) {
    const here = snap.source === "open" && fileName(snap.drawing).toLowerCase() === active.toLowerCase();
    const shown = parts.show({ handle: here ? o.handle : `${snap.drawing}|${o.handle}`, rowId: o.rowId, drawing: snap.drawing, type: className(o.class) });
    if (!shown) return;
  } else {
    if (!parts.clear()) return;
    $("propsMeta").textContent = [label(o), className(o.class)].join(" · ");
    $("props").innerHTML = `<p class="meta">This ${esc(className(o.class).toLowerCase())} has no record in the P&amp;ID database${
      snap.source === "file" ? " (or the drawing was changed after it was last saved)" : ""}, so it has no properties to show.</p>`;
    $("propsPanel").open = true;
  }
  chosen = i;
  view.highlight([i]);
  if (from === "list") view.frame(i);
  renderList();
  if (from === "view") $("objList").querySelector(`button[data-i="${i}"]`)?.scrollIntoView({ block: "nearest" });
  updateTools();
}

function noSelection() {
  view.highlight([]);
  renderList();
  $("propsMeta").textContent = "Choose an object in the list or in the drawing.";
  $("props").innerHTML = `<p class="meta">Properties of the chosen object appear here.</p>`;
  updateTools();
}

// ------------------------------------------------------------ loading
async function load({ keepView = false, select = null } = {}) {
  const path = $("drawing").value;
  if (!path || busy) return;
  busy = true;
  $("reload").disabled = $("drawing").disabled = true;
  $("objMeta").textContent = `Reading ${fileName(path)}…`;
  if (!keepView) $("viewMeta").textContent = "";
  const keep = select || (keepView && snap ? snap.objects[chosen]?.handle : null);
  if (!keepView || snap?.path !== path) undo = [];
  try {
    const next = await tool("p3d_pid_snapshot", { drawing: path });
    const same = keepView && snap && snap.path === next.path;
    snap = next;
    chosen = keep ? snap.objects.findIndex((o) => o.handle === keep) : -1;
    view.setData(snap, { keepView: same });
    view.highlight(chosen >= 0 ? [chosen] : []);
    const linked = snap.objects.filter((o) => o.rowId).length;
    $("objMeta").textContent = `${snap.objects.length} objects${linked < snap.objects.length ? `, ${linked} in the database` : ""}.`;
    $("viewMeta").textContent = [
      snap.drawing,
      snap.source === "open" ? "open in Plant 3D: as it is now" : "from the saved file",
      snap.truncated ? "too large: some of it is left out" : "",
    ].filter(Boolean).join(" · ");
    if (!keep) { if (parts.clear()) noSelection(); }
    applyGrid();          // the grid step is in inches; the drawing's units may differ
  } catch (e) {
    const old = /Unknown method/i.test(String(e?.message ?? e));
    $("objMeta").textContent = old
      ? "This Plant 3D plugin is older than this page. Rebuild and reload Plant3DMcpBridge to see P&IDs."
      : `Could not read ${fileName(path)}: ${e?.message ?? e}`;
    snap = null;
    view.setData(null);
  } finally {
    busy = false;
    $("reload").disabled = $("drawing").disabled = false;
  }
  renderKinds();
  renderList();
  updateTools();
  // A new or moved object: choose it, so its properties (tag, line number ...) are at hand.
  if (select && chosen >= 0) { const i = chosen; chosen = -1; choose(i, { from: "view" }); }
}

$("drawing").onchange = () => {
  if (!parts.clear()) { $("drawing").value = snap?.path || $("drawing").value; return; }
  remember("drawing", $("drawing").value);
  load();
};
$("reload").onclick = () => start();

async function start() {
  $("drawingMeta").textContent = "Reading the project…";
  try {
    const [info, status] = await Promise.all([tool("p3d_project_info"), fetch("/api/status").then((r) => r.json()).catch(() => ({}))]);
    active = fileName(status.activeDrawing);
    const part = (info.parts || []).find((p) => /pnid|p&id/i.test(p.part || ""));
    drawings = (part?.drawings || []).filter((d) => /\.dwg$/i.test(d)).sort((a, b) => byText(fileName(a), fileName(b)));
    $("drawingMeta").textContent = drawings.length
      ? `${drawings.length} in the project.`
      : "This project has no P&ID drawings.";
    const was = snap?.path || $("drawing").value || recall("drawing");
    $("drawing").innerHTML = drawings.map((d) =>
      `<option value="${esc(d)}">${esc(fileName(d))}${fileName(d).toLowerCase() === active.toLowerCase() ? " (open)" : ""}</option>`).join("");
    const pick = drawings.find((d) => d === was) || drawings.find((d) => fileName(d).toLowerCase() === active.toLowerCase()) || drawings[0];
    if (pick) { $("drawing").value = pick; await load({ keepView: pick === snap?.path }); }
    tools.load();             // again on Refresh: picks up tools added to Plant's palette
  } catch (e) {
    $("drawingMeta").textContent = `Could not read the project: ${e?.message ?? e}`;
  }
}

// ------------------------------------------------------------ grid and drawing tools
const UNIT_PER_INCH = { in: 1, mm: 25.4, cm: 2.54, m: 0.0254 };
const inches = () => UNIT_PER_INCH[snap?.units || "in"] || 1;
const fmt = (v) => (Math.round(v * 10000) / 10000).toString();

function applyGrid() {
  const step = Number($("gridStep").value);
  const ok = step > 0 && Number.isFinite(step);
  $("gridStep").classList.toggle("invalid", !ok);
  view.setGrid({ step: ok ? step * inches() : 0, show: $("gridShow").checked, snap: $("gridSnap").checked && ok });
  view.setOrtho($("ortho").checked);
  remember("grid", JSON.stringify({ step: $("gridStep").value, show: $("gridShow").checked, snap: $("gridSnap").checked, ortho: $("ortho").checked }));
}

/** Changes are made in the drawing open in Plant 3D, and only when it is the one shown. */
function editable() {
  return !!snap && snap.source === "open" && fileName(snap.drawing).toLowerCase() === active.toLowerCase();
}

function hint(text, error = false) {
  $("hint").textContent = text || defaultHint();
  $("hint").classList.toggle("err", !!error);
}
function defaultHint() {
  if (!snap) return "";
  if (!editable()) return `To draw on ${snap.drawing} or move things in it, open it in Plant 3D and press Refresh.`;
  const m = view.mode();
  if (m === "symbol") return "Click to place. Dropped on a line, a valve breaks into it. R turns the symbol.";
  if (m === "line") return "Click where the line starts: on a symbol or a line to connect to it.";
  if (snap.objects[chosen]?.kind === "line")
    return "Drag a square grip to stretch the line there, a diamond to move that segment. Shift: not square.";
  return "Click an object to choose it; drag it to move it. Delete erases the chosen object.";
}

function showCursor(p) {
  if (!p) { $("coords").textContent = ""; return; }
  const u = snap?.units || "in";
  if (p.kind === "delta") { $("coords").textContent = `Move ${fmt(p.x)}, ${fmt(p.y)} ${u}`; return; }
  const where = { vertex: " · on an end point", on: " · on a line" }[p.kind] || "";
  $("coords").textContent = `X ${fmt(p.x)}  Y ${fmt(p.y)} ${u}${where}`;
}

let rotation = null;    // symbol mode: degrees, or null to follow the line under the pointer
function setMode(mode) {
  if (mode !== "select" && !editable()) mode = "select";
  for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
  view.setMode(mode);
  rotation = null;
  $("rotate").hidden = mode !== "symbol";
  $("rotate").textContent = "Rotation: auto";
  document.querySelector(".pid-style").hidden = mode === "select";
  if (mode !== "select") fillStyles(mode === "line" ? "line" : "asset");
  else tools.setActive(null);
  hint();
  document.querySelector(".pid-canvas")?.focus({ preventScroll: true });
}
for (const b of document.querySelectorAll("[data-mode]")) b.onclick = () => setMode(b.dataset.mode);

$("rotate").onclick = () => {
  rotation = rotation == null ? 90 : (rotation + 90) % 360;
  if (rotation === 0) rotation = null;
  view.setRotation(rotation);
  $("rotate").textContent = rotation == null ? "Rotation: auto" : `Rotation: ${rotation}°`;
};

function updateTools() {
  const can = editable();
  for (const b of document.querySelectorAll("[data-mode]")) b.disabled = busy || (!can && b.dataset.mode !== "select");
  if (!can && view.mode() !== "select") setMode("select");
  $("undo").disabled = busy || !can || !undo.length;
  $("undo").title = undo.length ? `Undo the ${undo[0].what}` : "Undo the last change made on this page";
  $("erase").disabled = busy || !can || chosen < 0;
  pdfImport.setEnabled(can && !busy);
  tools.setEnabled(can && !busy, !snap ? "choose a drawing first" : can ? "busy" : `open ${snap.drawing} in Plant 3D to draw on it`);
  if (!busy && !$("hint").classList.contains("err")) hint();
}

// The styles to draw with, read once per drawing.
async function fillStyles(kind) {
  const sel = $("style");
  if (!palette || palette.drawing !== snap?.path) {
    sel.innerHTML = `<option value="">Reading styles…</option>`;
    try { palette = { ...(await tool("p3d_pid_palette", { drawing: snap.path })), drawing: snap.path }; }
    catch (e) { sel.innerHTML = ""; palette = null; hint(`Could not read the styles: ${e?.message ?? e}`, true); return; }
  }
  const styles = (palette.styles || []).filter((s) => s.kind === kind);
  sel.innerHTML = KINDS.map(([k, name]) => {
    const group = styles.filter((s) => (s.category || "Other") === k);
    return group.length ? `<optgroup label="${esc(name)}">${group.map((s) =>
      `<option value="${esc(s.name)}">${esc(s.name)}${s.inDrawing ? "" : " (project)"}</option>`).join("")}</optgroup>` : "";
  }).join("") || `<option value="">No ${kind === "line" ? "line" : "symbol"} styles in this project</option>`;
  const want = recall(`style.${kind}`);
  if (want && !styles.some((s) => s.name === want) && picked?.style === want)
    sel.insertAdjacentHTML("afterbegin", `<option value="${esc(want)}">${esc(want)} (tool palette)</option>`);
  if (want && [...sel.options].some((o) => o.value === want)) sel.value = want;
  tools.setActive(view.mode() === "select" ? null : sel.value);
  sel.onchange = () => {
    remember(`style.${kind}`, sel.value);
    tools.setActive(sel.value);
    document.querySelector(".pid-canvas")?.focus({ preventScroll: true });
  };
  if (palette.note) hint(palette.note);
}

/** Runs one change in Plant 3D, then reads the drawing again. */
async function change(what, run, { select } = {}) {
  if (busy) return null;
  busy = true;
  updateTools();
  hint(`${what}…`);
  let result;
  try {
    result = await run();
  } catch (e) {
    busy = false;
    view.dropGhost();
    updateTools();
    hint(`${what} failed: ${e?.message ?? e}`, true);
    return null;
  }
  busy = false;
  await load({ keepView: true, select: select?.(result) });
  refreshLive();
  const notes = [...(result?.warnings || []), ...(result?.warning ? [result.warning] : [])];
  hint(notes.join(" "), notes.length > 0);
  return result;
}

const at = (p) => [Number(p[0]), Number(p[1]), 0];

async function moveObject(i, dx, dy) {
  const o = snap.objects[i];
  const r = await change(`Moving ${label(o)}`,
    () => tool("p3d_pid_move", { handles: [o.handle], dx, dy, drawing: snap.path }, true), { select: () => o.handle });
  if (r?.moved?.length) undo.unshift({ kind: "move", handle: o.handle, dx, dy, what: `move of ${label(o)}` });
  updateTools();
}

async function reshapeLine(i, vertices) {
  const o = snap.objects[i];
  const before = o.vertices.map((p) => [p[0], p[1]]);
  const r = await change(`Stretching ${label(o)}`,
    () => tool("p3d_pid_edit_line", { handle: o.handle, vertices: vertices.map(at), drawing: snap.path }, true), { select: () => o.handle });
  if (r) {
    undo.unshift({ kind: "reshape", handle: o.handle, vertices: before, what: `stretch of ${label(o)}` });
    if (r.connections?.length) hint(r.connections.join(" "));
  }
  updateTools();
}

async function drawLine(points) {
  const style = $("style").value;
  if (!style) return hint("Choose a line style first.", true);
  const r = await change(`Drawing a ${style} line`,
    () => tool("p3d_pid_draw_line", { styleName: style, vertices: points.map(at), drawing: snap.path }, true), { select: (x) => x?.handle });
  if (r?.handle) undo.unshift({ kind: "add", handle: r.handle, what: `new line (${style})` });
  updateTools();
}

async function placeSymbol(point, rot) {
  const style = $("style").value;
  if (!style) return hint("Choose a symbol style first.", true);
  const r = await change(`Placing ${style}`,
    () => tool("p3d_pid_place_asset", { styleName: style, position: at(point), rotationDeg: rot, drawing: snap.path }, true), { select: (x) => x?.handle });
  if (r?.handle) undo.unshift({ kind: "add", handle: r.handle, what: `new symbol (${style})` });
  updateTools();
}

async function eraseChosen() {
  const o = snap?.objects?.[chosen];
  if (!o || !editable() || busy) return;
  if (!window.confirm(`Erase ${label(o)} (${className(o.class)}) from ${snap.drawing}?\n\nIts record goes from the P&ID database too. Plant 3D's UNDO can bring it back while the drawing is open.`)) return;
  if (!parts.clear()) return;
  const r = await change(`Erasing ${label(o)}`, () => tool("p3d_pid_erase", { handles: [o.handle], drawing: snap.path }, true));
  if (r?.erased?.length) { undo = undo.filter((u) => u.handle !== o.handle); chosen = -1; noSelection(); }
  updateTools();
}
$("erase").onclick = eraseChosen;
$("view").addEventListener("keydown", (e) => { if (e.key === "Delete" && view.mode() === "select") { e.preventDefault(); eraseChosen(); } });

$("undo").onclick = async () => {
  const u = undo[0];
  if (!u) return;
  let ok;
  if (u.kind === "reshape")
    ok = await change(`Undoing the ${u.what}`, () => tool("p3d_pid_edit_line", { handle: u.handle, vertices: u.vertices.map(at), connectEnds: false, drawing: snap.path }, true), { select: () => u.handle });
  else if (u.kind === "move")
    ok = await change(`Undoing the ${u.what}`, () => tool("p3d_pid_move", { handles: [u.handle], dx: -u.dx, dy: -u.dy, drawing: snap.path }, true), { select: () => u.handle });
  else {
    if (!parts.clear()) return;
    ok = await change(`Undoing the ${u.what}`, () => tool("p3d_pid_erase", { handles: [u.handle], drawing: snap.path }, true));
  }
  if (ok) undo.shift();
  updateTools();
};

try {
  const g = JSON.parse(recall("grid") || "null");
  if (g) { $("gridStep").value = g.step; $("gridShow").checked = !!g.show; $("gridSnap").checked = !!g.snap; $("ortho").checked = !!g.ortho; }
} catch {}
for (const id of ["gridStep", "gridShow", "gridSnap", "ortho"]) $(id).addEventListener("input", applyGrid);
applyGrid();

start();
