// Connect points: pick Point A and Point B (equipment + connection point), then route a pipe between them.
// Calls the bridge tools directly through the local backend. No Claude API and no API key.
import { HOSTED, waitForConnector } from "./api.js";
import { startLive } from "./live.js";
import { loadProjectModel } from "./projectmodel.js";
import { createEquipmentPanel } from "./equipmentpanel.js";
import { createPartPanel } from "./partpanel.js";

const $ = (id) => document.getElementById(id);
const resultEl = $("result");
let busy = false;
await waitForConnector();
const refreshLive = startLive($("live"), () => !busy);

let items = [];      // parts with ports, from p3d_list_connection_points
let units = "in";
const STORE = "p3d.route.";
const remember = (k, v) => { try { localStorage.setItem(STORE + k, v); } catch {} };
const recall = (k) => { try { return localStorage.getItem(STORE + k); } catch { return null; } };

fetch("/api/config").then((r) => r.json()).then((cfg) => {
  if (!cfg.hasApiKey && !HOSTED) $("chatlink").textContent = "Chat (needs API key)";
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

// ------------------------------------------------------------ labels
function fraction(v) {
  const whole = Math.floor(v + 1e-9), rest = v - whole;
  const fr = [[1 / 8, "1/8"], [1 / 4, "1/4"], [3 / 8, "3/8"], [1 / 2, "1/2"], [5 / 8, "5/8"], [3 / 4, "3/4"], [7 / 8, "7/8"]]
    .find(([f]) => Math.abs(f - rest) < 1e-3);
  if (rest < 1e-3) return `${whole}"`;
  if (!fr) return `${v}"`;
  return whole ? `${whole} ${fr[1]}"` : `${fr[1]}"`;
}
const sizeText = (nd) => (nd == null ? "" : units === "mm" ? String(nd) : fraction(nd));
const partName = (p) => p.Tag || p.ShortDescription || `${p.type} ${p.handle}`;
const portText = (p) =>
  [p.nozzle ? `${p.nozzle} (${p.name})` : p.name, p.connected ? "connected" : "open", p.nominalDiameter != null && sizeText(p.nominalDiameter), p.endType, p.direction]
    .filter(Boolean).join(", ");

// ------------------------------------------------------------ loading the drawing
async function loadPoints() {
  setBusy(true);
  const scope = $("scopeOpen").checked ? "open" : "equipment";
  try {
    let r = await tool("p3d_list_connection_points", { scope, limit: 2000 });
    // With "open" the equipment with every nozzle connected would drop out; add it back.
    if (scope === "open") {
      const eq = await tool("p3d_list_connection_points", { scope: "equipment", limit: 2000 });
      const seen = new Set(r.items.map((i) => i.handle));
      r.items.push(...eq.items.filter((i) => !seen.has(i.handle)));
    }
    units = r.units || "in";
    items = r.items.sort((a, b) =>
      (a.type === "Equipment" ? 0 : 1) - (b.type === "Equipment" ? 0 : 1) ||
      partName(a).localeCompare(partName(b), undefined, { numeric: true }));
    fillParts("A");
    fillParts("B");
    if (pidLines) renderLines();
    if (!items.length)
      show("No equipment found", { info: "The open drawing has no equipment with connection points. Open a 3D model drawing, or tick “Also list pipes and fittings with open ends”.", view: true });
  } catch (e) {
    showError("Could not read the drawing", e);
  } finally {
    setBusy(false);
  }
}

function fillParts(side) {
  const sel = $("part" + side);
  const empty = sel.dataset.cleared && !sel.value;   // left empty on purpose: do not bring back the last choice
  const keep = empty ? "" : sel.value || recall("part" + side);
  sel.innerHTML = "";
  let group = null, lastKind = null;
  for (const p of items) {
    const kind = p.type === "Equipment" ? "Equipment" : "Piping (open ends)";
    if (kind !== lastKind) {
      group = document.createElement("optgroup");
      group.label = kind;
      sel.appendChild(group);
      lastKind = kind;
    }
    const o = document.createElement("option");
    o.value = p.handle;
    const total = p.ports.length;
    o.textContent = `${partName(p)} (${p.openCount} of ${total} open)`;
    group.appendChild(o);
  }
  if (empty) sel.selectedIndex = -1;
  else if (keep && items.some((p) => p.handle === keep)) sel.value = keep;
  else if (side === "B" && items.length > 1) sel.selectedIndex = 1;
  fillPorts(side);
}

function fillPorts(side) {
  const part = items.find((p) => p.handle === $("part" + side).value);
  const sel = $("port" + side);
  const keep = sel.dataset.part === part?.handle ? sel.value : recall("port" + side);
  sel.innerHTML = "";
  sel.dataset.part = part?.handle || "";
  for (const port of part?.ports || []) {
    const o = document.createElement("option");
    o.value = port.name;
    o.textContent = portText(port);
    o.disabled = port.connected;
    sel.appendChild(o);
  }
  const ports = part?.ports || [];
  const pick = ports.find((p) => p.name === keep && !p.connected) || ports.find((p) => !p.connected);
  if (pick) sel.value = pick.name;
  else sel.selectedIndex = -1;
  describePort(side);
}

function selected(side) {
  const part = items.find((p) => p.handle === $("part" + side).value);
  const port = part?.ports.find((p) => p.name === $("port" + side).value);
  return part && port ? { part, port } : null;
}

// What the collapsed "Connection points" bar shows: the two chosen ends.
function updateConnectSummary() {
  const end = (side) => {
    const part = $("part" + side), port = $("port" + side);
    const p = part.selectedOptions[0], q = port.selectedOptions[0];
    if (!p || !part.value) return null;
    return p.textContent.replace(/\s*\(\d+ of \d+ open\)\s*$/, "") + (q && port.value && q.textContent ? " · " + q.textContent.split(",")[0] : "");
  };
  const a = end("A"), b = end("B");
  $("connectSummary").textContent = a && b ? `${a}  →  ${b}` : a || b ? `Point ${a ? "A" : "B"}: ${a || b}. Choose the other point.` : "Choose Point A and Point B.";
}

function describePort(side) {
  updateConnectSummary();
  const s = selected(side);
  const info = $("info" + side);
  if (!s) {
    info.textContent = $("part" + side).value ? "Every connection point on this part is already connected." : "";
    return;
  }
  const at = s.port.position.map((v) => Math.round(v * 100) / 100).join(", ");
  info.textContent = `Handle ${s.part.handle}, at ${at} ${units}`;
  suggestSize();
}

// The two chosen connection points, for marking in the 3D view.
function chosenPoints() {
  return ["A", "B"].flatMap((side) => {
    const s = selected(side);
    return s ? [{ position: s.port.position, size: s.port.nominalDiameter, text: `${side}  ${partName(s.part)} ${s.port.nozzle || s.port.name}`.trim() }] : [];
  });
}

/** Buttons that make a connection point seen in the 3D view Point A or Point B. */
function offerPoints(btns, part, ports) {
  for (const port of ports) {
    for (const side of ["A", "B"]) {
      const b = Object.assign(document.createElement("button"), { type: "button" });
      b.textContent = ports.length > 1 ? `${port.nozzle || port.name} as Point ${side}` : `Use as Point ${side}`;
      b.onclick = () => {
        pickPoint(side, { part, port });
        dropStaleLineNumber();
        $("connectPanel").open = true;       // the two ends are chosen in this panel
        redraw3D();
        const other = selected(side === "A" ? "B" : "A");
        setMessage({ info: other ? "Both points are chosen. Press Preview route (or Connect) in the Connection points pane." : `Point ${side} chosen. Click the other nozzle.` });
      };
      btns.append(b);
    }
  }
}

// ------------------------------------------------------------ spec and size
async function loadSpecs() {
  try {
    const r = await tool("p3d_list_specs");
    const sel = $("spec");
    sel.innerHTML = "";
    for (const s of r.specs || []) {
      const o = document.createElement("option");
      o.value = o.textContent = s;
      sel.appendChild(o);
    }
    const keep = recall("spec");
    if (keep && (r.specs || []).includes(keep)) sel.value = keep;
    await loadSizes();
  } catch (e) {
    showError("Could not read the pipe specs", e);
  }
}

let specSizes = [];
async function loadSizes() {
  const spec = $("spec").value;
  const sel = $("size");
  sel.innerHTML = "";
  specSizes = [];
  if (!spec) return;
  try {
    const r = await tool("p3d_spec_sizes", { spec, partType: "Pipe" });
    specSizes = r.nominalDiameters || [];
  } catch (e) {
    showError(`Could not read the sizes of ${spec}`, e);
  }
  for (const nd of specSizes) {
    const o = document.createElement("option");
    o.value = sizeText(nd);
    o.textContent = sizeText(nd);
    o.dataset.nd = nd;
    sel.appendChild(o);
  }
  suggestSize(true);
}

// Default the pipe size to the nozzle size at Point A (or B).
let userPickedSize = false;
function suggestSize(force = false) {
  if (userPickedSize && !force) return;
  const nd = selected("A")?.port.nominalDiameter ?? selected("B")?.port.nominalDiameter;
  const keep = recall("size");
  const sel = $("size");
  const match = [...sel.options].find((o) => nd != null && Math.abs(Number(o.dataset.nd) - nd) < 1e-6);
  if (match) sel.value = match.value;
  else if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
}

// ------------------------------------------------------------ preview / connect
function routingOptions() {
  const o = { flanges: $("flanges").checked ? "auto" : "none", joinEnds: $("joinEnds").checked, valves: $("pidValves").checked ? "pid" : "none" };
  for (const k of ["clearance", "cellSize", "margin", "insulation"]) {
    const v = $(k).value.trim();
    if (v !== "") o[k] = Number(v);
  }
  for (const k of ["viaRack", "noPockets", "noHighPoints", "gravity"]) if ($(k).checked) o[k] = true;
  return o;
}

/** The P&ID line picked with "Use", while Point A and Point B are still its ends; else null. */
function usedLine() {
  const line = pidLines && activeLine != null ? pidLines[activeLine] : null;
  const a = selected("A"), b = selected("B");
  if (!line || !a || !b) return null;
  const st = lineState(line);
  const same = (m, x) => m.part?.handle === x.part.handle && m.port?.name === x.port.name;
  // At a tee end of a branch there is nothing to compare with.
  const fits = (m, x, other) => (st.status === "branch" && other) || same(m, x);
  return fits(st.a, a, st.onLine[0]) && fits(st.b, b, st.onLine[1]) ? line : null;
}

/** Points changed by hand: a line number that came with a P&ID line no longer applies. */
function dropStaleLineNumber() {
  const line = pidLines && activeLine != null ? pidLines[activeLine] : null;
  if (line && !usedLine() && norm($("lineNumber").value) === norm(line.lineNumber)) $("lineNumber").value = "";
}

function buildArgs(preview) {
  const a = selected("A"), b = selected("B");
  if (!a || !b) throw new Error("Pick an open connection point for both Point A and Point B.");
  if (a.part.handle === b.part.handle && a.port.name === b.port.name) throw new Error("Point A and Point B are the same connection point.");
  const spec = $("spec").value, size = $("size").value;
  if (!spec || !size) throw new Error("Pick a spec and a size.");
  const args = {
    from: { handle: a.part.handle, port: a.port.name },
    to: { handle: b.part.handle, port: b.port.name },
    spec, size, preview,
    ...routingOptions(),
  };
  // The line number field: the new pipe goes on that line. A P&ID line picked with "Use" fills it in,
  // and brings its service, for as long as its ends stay selected.
  const lineNumber = $("lineNumber").value.trim();
  if (lineNumber) args.lineNumber = lineNumber;
  const line = usedLine();
  if (line?.service && (!lineNumber || norm(lineNumber) === norm(line.lineNumber))) args.service = line.service;
  if (!preview && edit && edit.changed && edit.key === editKey(args)) args.points = edit.points;
  return { args, a, b };
}

async function run(preview) {
  let built;
  try {
    built = buildArgs(preview);
  } catch (e) {
    return showError("Not ready", e);
  }
  const { args, a, b } = built;
  remember("partA", a.part.handle); remember("portA", a.port.name);
  remember("partB", b.part.handle); remember("portB", b.port.name);
  remember("spec", args.spec); remember("size", args.size);

  const what = `${partName(a.part)} ${a.port.name} → ${partName(b.part)} ${b.port.name}`;
  show(preview ? "Planning route…" : "Routing pipe…", { info: `${what}, ${args.spec} ${args.size}. This can take a few seconds in a busy model.`, view: true });
  setBusy(true);
  try {
    // The tool is a write (it can draw), so the server wants confirmed:true even for a preview.
    // Pressing Preview or Connect is that confirmation; a preview never draws.
    const r = await tool("p3d_route_between", args, true);
    renderResult(r, what, preview);
    if (!preview) await loadPoints();
  } catch (e) {
    showError(preview ? "No route" : "Connect failed", e);
  } finally {
    setBusy(false);
    refreshLive();
  }
}

// ------------------------------------------------------------ editing the proposed route
// The preview's route can be changed by dragging legs in the 3D view. Connect then draws that route.
let edit = null;     // { key, planned, points, committed, history, report, changed, args }
const editKey = (args) => JSON.stringify([args.from, args.to, args.spec, args.size, args.flanges]);
const samePts = (p, q) => p.length === q.length && p.every((x, i) => x.every((v, k) => Math.abs(v - q[i][k]) < 1e-6));

function editConfig() {
  if (!edit) return null;
  return {
    planned: edit.planned,
    ends: { from: edit.args.from.handle, to: edit.args.to.handle },
    clearance: edit.args.clearance ?? edit.clearance,
    nominal: sizeNumber(edit.args.size),
    flanged: edit.args.flanges === "auto",
    onChange: (points, report, how) => {
      edit.points = points;
      edit.report = report;
      if (how.final && !how.initial && !how.cancelled && !samePts(points, edit.committed)) {
        edit.history.push(edit.committed);
        edit.committed = points;
      }
      edit.changed = !samePts(points, edit.planned);
      renderEditBar();
    },
  };
}

// The preview's bar: Undo and Reset to planned follow the edits; the message gives the route's
// length and elbows, and lists the warnings (the planner's, broken rules, problems with the edit).
function renderEditBar() {
  if (!edit) return;
  const r = edit.report;
  const n = (v) => `${fmtNum(v)} ${units}`;
  const elbows = (k) => `${k} elbow${k === 1 ? "" : "s"}`;
  const undo = $("editUndo"), reset = $("editReset"), go = $("goconnect");
  if (undo) undo.disabled = !edit.history.length;
  if (reset) reset.disabled = !edit.changed;
  if (go) {
    go.textContent = edit.changed ? "Connect with edited route" : "Connect";
    go.disabled = r.blocking;
    go.title = r.blocking ? "Fix the route first: " + r.problems[0] : "";
  }
  const v = edit.valves.length
    ? ` Valves from the P&ID, in order from A: ${edit.valves.map((x) => x.tag || "valve").join(", ")}` +
      (edit.changed ? " (shown as far along as the P&ID puts them; each goes on the nearest straight pipe with room)." : ".")
    : "";
  setMessage({
    warnings: [...edit.warnings, ...r.problems],
    info: (edit.changed
      ? `Edited route: ${n(r.length)}, ${elbows(r.elbows)} (planned ${n(edit.plannedLength)}, ${elbows(edit.plannedElbows)}).`
      : `${n(edit.plannedLength)}, ${elbows(edit.plannedElbows)}.${undo ? " Drag a green leg to move it." : ""}`) + v,
  });
}

/** The P&ID valves to mark on the preview: where the planner put them, or by distance once the route is edited. */
function previewValves() {
  if (!edit) return [];
  return edit.valves.map((x) => (edit.changed ? { ...x, position: null } : x));
}

function setEditPoints(points) {
  if (!points) return;
  edit.committed = points;
  edit.points = points;
  redraw3D();
}

// What the bar warns about after planning or drawing a route.
function routeWarnings(r) {
  const broken = (r.route?.rules?.checks || []).filter((c) => !c.ok)
    .map((c) => `${c.hard ? "Broken" : "Preference not met"}: ${c.rule}. ${c.detail}`);
  const joins = (r.joins || []).filter((j) => !j.ok).map((j) => `Not joined at ${j.handle} ${j.port}: ${j.detail}`);
  return [...(r.warnings || []), ...broken, ...joins];
}

function renderResult(r, what, preview) {
  const route = r.route || {};
  const u = r.units || route.units || units;
  const len = r.length ?? route.length;
  const elbows = r.elbowCount ?? route.elbowCount;
  const warnings = routeWarnings(r);
  const placedValves = (r.valves || []).filter((v) => v.placed);
  const handles = [...(r.created || []).map((c) => c.handle), ...placedValves.map((v) => v.handle)].filter(Boolean);
  if (!preview) {
    edit = null;
    modelData = null;     // read the model again, with the new pipe in it
    const valveText = (r.valves || []).length
      ? ` Valves from the P&ID: ${placedValves.length ? placedValves.map((v) => v.tag || "valve").join(", ") + " placed" : "none placed"}` +
        `${placedValves.length < r.valves.length ? ` (${r.valves.length - placedValves.length} not placed, see the warnings)` : ""}.`
      : "";
    show(route.edited ? "Pipe routed (edited route)" : "Pipe routed", {
      info: `${what}: ${fmtNum(len)} ${u}, ${elbows} elbow${elbows === 1 ? "" : "s"}, ${(r.created || []).length} parts created.${valveText}`,
      warnings,
      buttons: handles.length ? `<button type="button" id="zoomnew">Zoom to new pipe</button>` : "",
      view: { highlight: handles },
    });
    if (handles.length) $("zoomnew").onclick = () => tool("p3d_zoom", { handles }).catch((e) => showError("Zoom failed", e));
    return;
  }
  const args = buildArgs(true).args;
  edit = {
    key: editKey(args), args, clearance: route.clearance, warnings,
    planned: route.points || [], points: route.points || [], committed: route.points || [], history: [],
    plannedLength: route.length, plannedElbows: route.elbowCount, report: { length: route.length, elbows: route.elbowCount, problems: [] }, changed: false,
    valves: r.valves || [],
  };
  // Legs between two elbows can be dragged; a route with none has nothing to undo.
  const editable = (route.points || []).length > 3;
  const ends = ["A", "B"].map((side) => { const x = selected(side); return x ? `${partName(x.part)} ${x.port.nozzle || x.port.name}` : ""; });
  show("Route preview", {
    buttons: (editable ? `<button type="button" id="editUndo">Undo</button><button type="button" id="editReset">Reset to planned</button>` : "") +
      `<button type="button" id="goconnect" class="run">Connect</button>`,
    view: { route: () => ({ ...route, points: edit?.points || route.points, edit: editConfig(), valves: previewValves(), fromLabel: `A  ${ends[0]}`.trim(), toLabel: `B  ${ends[1]}`.trim() }) },
  });
  if (editable) {
    $("editUndo").onclick = () => setEditPoints(edit.history.pop());
    $("editReset").onclick = () => { edit.history.push(edit.committed); setEditPoints(edit.planned); };
  }
  $("goconnect").onclick = () => run(false);
  renderEditBar();
}

// ------------------------------------------------------------ P&ID line list
// Lines come from every P&ID drawing in the project (p3d_pid_line_list). Each end (equipment tag +
// nozzle tag) is matched to an equipment port in the open 3D model, whose ports carry their nozzle tag.
let pidLines = null;
let activeLine = null;
let picked = new Set();    // indexes of the lines ticked for routing together

async function loadLines() {
  const btn = $("loadLines");
  btn.disabled = true;
  $("linesMeta").textContent = "Reading the P&ID project database…";
  try {
    // A branch from line to line has no equipment at either end, so ask for every segment and keep the
    // ones that say where they run. The rest are pieces of symbols with nothing to route.
    const r = await tool("p3d_pid_line_list", { includeUnconnected: true });
    const all = r.lines || [];
    pidLines = all.filter((l) => l.from || l.to || l.fromText || l.toText);
    $("lineNumbers").innerHTML = [...new Set(all.map((l) => l.lineNumber).filter(Boolean))]
      .map((n) => `<option value="${esc(n)}"></option>`).join("");
    picked = new Set();
    activeLine = null;
    const dwgs = (r.drawings || []).join(", ");
    $("linesMeta").textContent = `${pidLines.length} ${pidLines.length === 1 ? "line" : "lines"}` +
      (dwgs ? ` from ${dwgs}` : "") + "." + unconnectedNote(all.length - pidLines.length);
    remember("linesLoaded", "1");
    renderLines();
  } catch (e) {
    const old = /Unknown method/i.test(String(e?.message ?? e));
    $("linesMeta").textContent = old
      ? "This Plant 3D plugin is older than this page. Rebuild and reload Plant3DMcpBridge to read the P&ID line list."
      : `Could not read the line list: ${e?.message ?? e}`;
  } finally {
    btn.disabled = false;
    btn.textContent = pidLines ? "Reload" : "Load line list";
  }
}

const norm = (s) => String(s ?? "").trim().toUpperCase();

function unconnectedNote(n) {
  if (!n) return "";
  return ` ${n} other line ${n === 1 ? "segment is" : "segments are"} not listed because nothing is attached at either end on the P&ID.`;
}

// Inches as a number from a P&ID size: 4", 1-1/2", 1 1/2", 3/4", 150 (mm).
function sizeNumber(text) {
  const s = String(text ?? "").replace(/["”]|in\b/gi, "").trim().split(/\s*x\s*/i)[0];
  const m = s.match(/^(\d+(?:\.\d+)?)?(?:[\s-]+)?(?:(\d+)\/(\d+))?$/);
  if (!m || (!m[1] && !m[2])) return NaN;
  return (m[1] ? Number(m[1]) : 0) + (m[2] ? Number(m[2]) / Number(m[3]) : 0);
}

// The other line an end runs into, when it is not on equipment: its tag as the P&ID writes it.
function endLine(line, end, text) {
  if (end?.equipment || !text) return null;
  return pidLines.some((l) => l !== line && norm(l.tag) === norm(text)) ? text : null;
}

// Find the 3D equipment port for one P&ID line end.
function matchEnd(end) {
  if (!end?.equipment) return { problem: "No equipment at this end on the P&ID" };
  const eq = items.find((p) => p.type === "Equipment" && norm(p.Tag) === norm(end.equipment));
  if (!eq) return { problem: `${end.equipment} is not in this model` };
  if (!end.nozzle) return { problem: `No nozzle on ${end.equipment} at this end on the P&ID`, part: eq };
  const port = eq.ports.find((p) => norm(p.nozzle) === norm(end.nozzle));
  if (!port) {
    const anyTags = eq.ports.some((p) => p.nozzle);
    return { problem: anyTags ? `${end.equipment} has no nozzle ${end.nozzle} in this model` : `${end.equipment}: nozzle tags not available (rebuild the plugin)`, part: eq };
  }
  return { part: eq, port };
}

function lineState(line) {
  const a = matchEnd(line.from), b = matchEnd(line.to);
  const onLine = [endLine(line, line.from, line.fromText), endLine(line, line.to, line.toText)];
  if (onLine[0]) a.problem = `Starts on line ${onLine[0]}`;
  if (onLine[1]) b.problem = `Ends on line ${onLine[1]}`;
  const problems = [a.problem, b.problem].filter(Boolean);
  const connected = [a, b].filter((m) => m.port?.connected).map((m) => `${partName(m.part)} ${m.port.nozzle}`);
  const notes = [];
  const lineNd = sizeNumber(line.size);
  for (const m of [a, b])
    if (m.port && !Number.isNaN(lineNd) && m.port.nominalDiameter != null && Math.abs(m.port.nominalDiameter - lineNd) > 1e-6)
      notes.push(`${partName(m.part)} ${m.port.nozzle} is ${sizeText(m.port.nominalDiameter)}, the line is ${line.size}: a reducer is needed there.`);
  const specKnown = !line.spec || [...$("spec").options].some((o) => norm(o.value) === norm(line.spec));
  if (!specKnown) notes.push(`Spec ${line.spec} is not in this project's spec sheets; pick a spec before connecting.`);
  let status = "ready", label = "Ready";
  // A branch can be routed once the tee is in the 3D model: any other end must still be found.
  const branch = onLine.some(Boolean) && [a, b].every((m, i) => onLine[i] || !m.problem);
  if (branch) {
    status = "branch"; label = "Branch";
    notes.unshift("Press Use to add the tee it needs.");
  }
  else if (problems.length) { status = "missing"; label = "Not in this model"; }
  else if (connected.length) { status = "done"; label = "Already connected"; }
  return { a, b, onLine, problems, connected, notes, status, label };
}

function renderLines() {
  const host = $("lines");
  if (!pidLines) return;
  if (!pidLines.length) {
    host.innerHTML = `<p class="meta">No pipe lines with equipment at their ends were found in the project's P&amp;ID drawings.</p>`;
    return;
  }
  const endText = (e, fallback) => e?.equipment ? `${e.equipment}${e.nozzle ? " " + e.nozzle : ""}` : (fallback || "–");
  // One row per line: pick, line, its two ends, size and spec, state, why, Use.
  const rows = pidLines.map((line, i) => {
    const st = lineState(line);
    const why = [...st.problems, ...(st.connected.length ? [`Already connected at ${st.connected.join(" and ")}`] : []), ...st.notes];
    const name = esc(lineName(line)) + (line.tag && line.lineNumber && line.tag !== line.lineNumber ? `<span class="sub"> ${esc(line.tag)}</span>` : "");
    return `<tr class="${activeLine === i ? "active" : ""}">
      <td class="lt-pick"><input type="checkbox" class="pick" data-i="${i}" aria-label="Select ${esc(lineName(line))}" ${st.status === "ready" ? "" : "disabled"} ${picked.has(i) ? "checked" : ""}></td>
      <td class="lt-name">${name}</td>
      <td>${esc(endText(line.from, line.fromText))}</td>
      <td>${esc(endText(line.to, line.toText))}</td>
      <td>${esc(line.size || "")}</td>
      <td>${esc(line.spec || "")}</td>
      <td class="lt-valves">${valveCell(line)}</td>
      <td><span class="chip ${st.status}">${esc(st.label)}</span></td>
      <td class="lt-why">${why.map(esc).join("<br>")}</td>
      <td class="lt-use">${canPlaceValves(line, st)
        ? `<button type="button" class="valves" data-i="${i}" title="Put this line's P&amp;ID valves into its 3D pipe">Place valves</button>`
        : `<button type="button" class="use" data-i="${i}" ${st.status === "ready" || st.status === "branch" ? "" : "disabled"}>Use</button>`}</td>
    </tr>`;
  }).join("");
  const ready = pidLines.map((line, i) => i).filter((i) => lineState(pidLines[i]).status === "ready");
  picked = new Set([...picked].filter((i) => ready.includes(i)));
  host.innerHTML = `<div class="lc-batch">
      <label class="field check"><input type="checkbox" id="pickAll" ${ready.length ? "" : "disabled"}> <span>Select all ready (${ready.length})</span></label>
      <button type="button" id="previewPicked"></button>
    </div><div class="linetable-wrap"><table class="linetable">
      <thead><tr><th class="lt-pick"><span class="sr-only">Select</span></th><th>Line</th><th>From</th><th>To</th><th>Size</th><th>Spec</th><th>Valves</th><th>Status</th><th>Notes</th><th class="lt-use"><span class="sr-only">Use</span></th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  const update = () => {
    $("previewPicked").textContent = `Preview selected (${picked.size})`;
    $("previewPicked").disabled = busy || !picked.size;
    $("pickAll").checked = ready.length > 0 && picked.size === ready.length;
    $("pickAll").indeterminate = picked.size > 0 && picked.size < ready.length;
  };
  update();
  $("pickAll").onchange = () => {
    picked = new Set($("pickAll").checked ? ready : []);
    for (const c of host.querySelectorAll("input.pick")) c.checked = picked.has(Number(c.dataset.i));
    update();
  };
  for (const c of host.querySelectorAll("input.pick"))
    c.onchange = () => { if (c.checked) picked.add(Number(c.dataset.i)); else picked.delete(Number(c.dataset.i)); update(); };
  $("previewPicked").onclick = () => previewPicked();
  for (const b of host.querySelectorAll("button.use")) b.onclick = () => useLine(Number(b.dataset.i));
  for (const b of host.querySelectorAll("button.valves")) b.onclick = () => placeLineValves(Number(b.dataset.i));
}

// A line already piped in 3D (connected at its From nozzle) whose P&ID shows valves: they can be placed into it.
function canPlaceValves(line, st) {
  return st.status === "done" && st.a.port?.connected && (line.inline || []).some((x) => x.isValve);
}

// Puts a routed line's P&ID valves into its 3D pipe, walking the pipe from the line's From nozzle.
// Valves already on the line (same tag) are left as they are.
async function placeLineValves(i) {
  const line = pidLines[i];
  const st = lineState(line);
  if (!canPlaceValves(line, st)) return;
  const name = lineName(line);
  const tags = line.inline.filter((x) => x.isValve).map((x) => x.tag || "valve").join(", ");
  activeLine = i;
  renderLines();
  show(`Placing valves on ${name}…`, { info: `${tags}, from ${line.from.equipment} ${line.from.nozzle || ""}`.trim() + ".", view: true });
  setBusy(true);
  try {
    const r = await tool("p3d_place_valves", {
      lineNumber: line.lineNumber || line.tag,
      start: { handle: st.a.part.handle, port: st.a.port.name },
      fromTag: line.from?.equipment, toTag: line.to?.equipment,
    }, true);
    const vs = r.valves || [];
    const placed = vs.filter((v) => v.placed), had = vs.filter((v) => v.already);
    const missed = vs.length - placed.length - had.length;
    const parts = [
      placed.length ? `${placed.map((v) => v.tag || "valve").join(", ")} placed` : "",
      had.length ? `${had.map((v) => v.tag || "valve").join(", ")} already in the model` : "",
      missed ? `${missed} not placed (see the warnings)` : "",
    ].filter(Boolean);
    modelData = null;     // read the model again, with the valves in it
    show(placed.length ? `Valves placed on ${name}` : `No valves placed on ${name}`, {
      info: (parts.join("; ") || "The P&ID shows no valves for this line") + ".",
      warnings: r.warnings || [],
      buttons: placed.length ? `<button type="button" id="zoomvalves">Zoom to valves</button>` : "",
      view: { highlight: [...placed, ...had].map((v) => v.handle).filter(Boolean) },
    });
    if (placed.length) $("zoomvalves").onclick = () => tool("p3d_zoom", { handles: placed.map((v) => v.handle) }).catch((e) => showError("Zoom failed", e));
    await loadPoints();
  } catch (e) {
    showError(`Could not place the valves on ${name}`, e);
  } finally {
    setBusy(false);
    refreshLive();
  }
}

// The P&ID's valves on a line, in order from its From end: tag and kind.
function valveCell(line) {
  const vs = (line.inline || []).filter((x) => x.isValve);
  return vs.map((x) => `<span title="${esc(x.specPart || "")}">${esc(x.tag || "?")}${x.class ? ` <span class="sub">${esc(String(x.class).replace(/Valve$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase())}</span>` : ""}</span>`).join("<br>") || "–";
}

// Line number, spec and size of a line (spec and size where the project offers them).
async function pickPipe(line) {
  $("lineNumber").value = line.lineNumber || "";
  const specOpt = [...$("spec").options].find((o) => norm(o.value) === norm(line.spec));
  if (specOpt && $("spec").value !== specOpt.value) { $("spec").value = specOpt.value; await loadSizes(); }
  const nd = sizeNumber(line.size);
  const sizeOpt = [...$("size").options].find((o) => !Number.isNaN(nd) && Math.abs(Number(o.dataset.nd) - nd) < 1e-6);
  if (sizeOpt) { $("size").value = sizeOpt.value; userPickedSize = true; }
  return { specOpt, sizeOpt };
}

function pickPoint(side, m) {
  $("part" + side).value = m.part.handle;
  fillPorts(side);
  $("port" + side).value = m.port.name;
  describePort(side);
}

// The ends of the branch line in use that still need a point.
let branchWork = null;   // { name, todo: [{ side, other }], warn }
let teeSide = null;      // the point the next tee is for

function showBranch({ done = "", warnings = [], highlight = [] } = {}) {
  const { name, todo, warn } = branchWork;
  const open = todo.filter((t) => !selected(t.side));
  const still = open.map((t) => `Point ${t.side} needs a tee on line ${t.other}`).join("; ");
  show(`Branch line ${name}`, {
    info: [done, open.length
      ? `${still}. Press Add tee for that point, or, if the tee is already in the model, choose its open end on the left.`
      : "Both points are chosen. Preview route, or Connect to draw the branch."].filter(Boolean).join(" "),
    warnings: [...warnings, ...warn],
    buttons: open.map((t) => `<button type="button" class="teefor" data-side="${t.side}">Add tee for Point ${t.side}</button>`).join(""),
    view: { highlight },
  });
  for (const b of resultEl.querySelectorAll("button.teefor"))
    b.onclick = () => {
      teeSide = b.dataset.side;
      const other = todo.find((t) => t.side === teeSide).other;
      setMessage({ info: `In the 3D view, click the pipe of line ${other} where the branch should leave, then press Add tee here.` });
    };
}

// ------------------------------------------------------------ adding a tee to a pipe
// pipe: { handle, start, end, size, spec, line, od } from the 3D view; at: where it was clicked.
async function teeForm(pipe, at) {
  const { pipeScale, branchDirections, branchStub } = await import("./tee.js");
  const host = resultEl.querySelector(".v3d-host");
  if (!host || !viewer) return;
  resultEl.querySelector(".tee-form")?.remove();
  const scale = pipeScale(pipe.start, pipe.end);
  const dirs = branchDirections(pipe.start, pipe.end);
  const runNd = sizeNumber(pipe.size);
  const sizes = [...$("size").options].filter((o) => !(Number(o.dataset.nd) > runNd + 1e-6));
  const sameAsRun = sizes.find((o) => Math.abs(Number(o.dataset.nd) - runNd) < 1e-6)?.value;
  const wanted = sizes.some((o) => o.value === $("size").value) ? $("size").value : sameAsRun;

  const form = document.createElement("div");
  form.className = "tee-form";
  form.innerHTML = `<p class="cap">Add a tee to ${esc([pipe.size, pipe.spec, "pipe"].filter(Boolean).join(" "))}${pipe.line ? ` of line ${esc(pipe.line)}` : ""}</p>
    <label>${esc(scale.label)} (${esc(units)})
      <input type="number" class="tee-at" step="any" min="${scale.min}" max="${scale.max}" value="${scale.valueOf(at || pipe.start)}"></label>
    <label>Branch leaves <select class="tee-dir">${dirs.map((d) => `<option value="${d.value}">${esc(d.label)}</option>`).join("")}</select></label>
    <label>Branch size <select class="tee-size">${sizes.map((o) => `<option${o.value === wanted ? " selected" : ""}>${esc(o.value)}</option>`).join("")}</select></label>
    <div class="btns"><button type="button" class="tee-add run">Add tee in Plant 3D</button> <button type="button" class="tee-cancel">Cancel</button></div>
    <p class="meta tee-note">The green stub shows where the branch leaves. The pipe is from ${scale.min} to ${scale.max}.</p>`;
  host.after(form);
  const q = (s) => form.querySelector(s);

  const centre = () => scale.pointAt(Number(q(".tee-at").value));
  const mark = () => {
    const dir = dirs.find((d) => d.value === q(".tee-dir").value);
    const stub = { name: "Tee here", size: q(".tee-size").value || pipe.size, points: branchStub(centre(), dir.vec, Math.max(pipe.od * 5, 12)) };
    scene3D.mod.buildModelScene(viewer, sceneArgs({ route: scene3D.route(), routes: [...scene3D.routes, stub], highlight: scene3D.highlight, keepCamera: true }));
  };
  q(".tee-at").oninput = q(".tee-dir").onchange = q(".tee-size").onchange = mark;
  q(".tee-cancel").onclick = () => { form.remove(); redraw3D(); };
  q(".tee-add").onclick = () => addTee(form, pipe, centre());
  mark();
  form.scrollIntoView({ block: "nearest" });
}

async function addTee(form, pipe, point) {
  const note = form.querySelector(".tee-note");
  const direction = form.querySelector(".tee-dir").value;
  const branchSize = form.querySelector(".tee-size").value;
  const say = (text, bad = false) => { note.textContent = text; note.className = `meta tee-note${bad ? " err" : ""}`; };
  if (!window.confirm(`Cut this pipe and add a tee with a ${branchSize || pipe.size} branch toward ${direction}?
This changes the drawing.`)) return;
  setBusy(true);
  form.querySelector(".tee-add").disabled = true;
  say("Adding the tee…");
  let r;
  try {
    const args = { handle: pipe.handle, point, direction };
    if (branchSize) args.branchSize = branchSize;
    r = await tool("p3d_add_tee", args, true);   // confirmed above
  } catch (e) {
    say(`No tee was added. ${e?.message ?? e}`, true);
    form.querySelector(".tee-add").disabled = false;
    return;
  } finally {
    setBusy(false);
  }
  modelData = null;
  edit = null;
  if (!$("scopeOpen").checked) {
    $("scopeOpen").checked = true;
    remember("scopeOpen", "1");
  }
  await loadPoints();
  // Put the new open end where the branch line needs it.
  const need = branchWork?.todo.filter((t) => !selected(t.side)) || [];
  const side = need.find((t) => t.side === teeSide)?.side || need[0]?.side;
  const part = items.find((p) => p.handle === r.openPort.handle);
  const port = part?.ports.find((p) => p.name === r.openPort.port);
  if (side && port) pickPoint(side, { part, port });
  teeSide = null;
  const done = `Tee added (${r.part}).${side && port ? ` Point ${side} is set to its open end.` : " Its open end is now in the point lists."}`;
  const warnings = (r.warnings || []).map((w) => `Check in Plant 3D: ${w}`);
  if (branchWork) showBranch({ done, warnings, highlight: [r.tee] });
  else show("Tee added", { info: done, warnings, view: { highlight: [r.tee] } });
  refreshLive();
}

// A branch: the equipment end is filled in if there is one; each other end needs a tee on that line.
async function useBranch(i) {
  const line = pidLines[i];
  activeLine = i;
  if (!$("scopeOpen").checked) {
    $("scopeOpen").checked = true;
    remember("scopeOpen", "1");
  }
  await loadPoints();       // lists open ends on piping, including a tee just added
  const st = lineState(line);
  const todo = [];
  for (const [side, m, other] of [["A", st.a, st.onLine[0]], ["B", st.b, st.onLine[1]]]) {
    if (m.port) { pickPoint(side, m); continue; }
    // Left empty on purpose: a point kept from before would connect the wrong things.
    $("part" + side).selectedIndex = -1;
    $("part" + side).dataset.cleared = "1";
    fillPorts(side);
    describePort(side);
    todo.push({ side, other });
  }
  const { specOpt, sizeOpt } = await pickPipe(line);
  const warn = [];
  if (!specOpt && line.spec) warn.push(`Spec ${line.spec} is not available here; check the spec before connecting.`);
  if (!sizeOpt && line.size) warn.push(`Size ${line.size} is not offered by ${$("spec").value}; check the size before connecting.`);
  $("connectPanel").open = true;
  renderLines();
  branchWork = { name: lineName(line), todo, warn };
  showBranch();
}

async function useLine(i) {
  const line = pidLines[i];
  const st = lineState(line);
  if (st.status === "branch") return useBranch(i);
  if (st.status !== "ready") return;
  branchWork = null;
  activeLine = i;
  // Point A = P&ID "From", Point B = "To" (the P&ID flow direction).
  pickPoint("A", st.a);
  pickPoint("B", st.b);
  const { specOpt, sizeOpt } = await pickPipe(line);
  renderLines();

  const lines = [
    `${line.from.equipment} ${line.from.nozzle} → ${line.to.equipment} ${line.to.nozzle}`,
    `${line.size || "?"} ${line.spec || "?"}${line.service ? `, service ${line.service}` : ""}${line.drawing ? `, from ${line.drawing}` : ""}`,
  ];
  const warn = [...st.notes];
  if (!specOpt && line.spec) warn.push(`Spec ${line.spec} is not available here; the spec currently selected will be used.`);
  if (!sizeOpt && line.size) warn.push(`Size ${line.size} is not offered by ${$("spec").value}; check the size before connecting.`);
  show(`Line ${line.lineNumber || line.tag} ready`, {
    info: `${lines.join(". ")}. Point A, Point B, spec and size are filled in.`,
    warnings: warn,
    buttons: `<button type="button" id="linePreview">Preview route</button><button type="button" id="lineConnect" class="run">Connect</button>`,
    view: true,
  });
  $("linePreview").onclick = () => run(true);
  $("lineConnect").onclick = () => run(false);
  if (matchMedia("(max-width: 860px)").matches) resultEl.scrollIntoView({ behavior: "smooth" });
}

// ------------------------------------------------------------ routing several lines
// Preview plans the ticked lines one after another, each routed around the ones before it, larger sizes
// first. Connect then draws exactly those routes; the plugin checks each against the rules once more.
const lineName = (line) => line.lineNumber || line.tag || "–";
let stopBatch = false;

// The tool arguments for one P&ID line, or an Error saying why it cannot be routed.
async function lineArgs(line, sizesBySpec, usedNozzles) {
  const st = lineState(line);
  if (st.status !== "ready") throw new Error(st.problems[0] || st.label);
  const ends = [st.a, st.b].map((m) => ({ handle: m.part.handle, port: m.port.name, nozzle: `${partName(m.part)} ${m.port.nozzle}` }));
  for (const e of ends) {
    const other = usedNozzles.get(`${e.handle}|${e.port}`);
    if (other) throw new Error(`Nozzle ${e.nozzle} is already taken by line ${other}.`);
  }

  const options = [...$("spec").options].map((o) => o.value);
  const spec = line.spec ? options.find((s) => norm(s) === norm(line.spec)) : $("spec").value;
  if (!spec) throw new Error(line.spec ? `Spec ${line.spec} is not in this project's spec sheets.` : "The line has no spec; pick one in the Pipe section.");
  if (!sizesBySpec.has(spec)) sizesBySpec.set(spec, (await tool("p3d_spec_sizes", { spec, partType: "Pipe" })).nominalDiameters || []);
  const wanted = line.size ? sizeNumber(line.size) : st.a.port.nominalDiameter;
  const nd = sizesBySpec.get(spec).find((x) => Math.abs(Number(x) - wanted) < 1e-6);
  if (nd == null) throw new Error(line.size ? `Spec ${spec} has no size ${line.size}.` : "The line has no size.");

  const args = {
    from: { handle: ends[0].handle, port: ends[0].port },
    to: { handle: ends[1].handle, port: ends[1].port },
    spec, size: sizeText(Number(nd)), ...routingOptions(),
  };
  if (line.service) args.service = line.service;
  if (line.lineNumber) args.lineNumber = line.lineNumber;
  return { args, ends, notes: st.notes };
}

async function previewPicked() {
  if (busy || !picked.size) return;
  const size = (i) => sizeNumber(pidLines[i].size) || 0;
  const order = [...picked].sort((x, y) => size(y) - size(x) || x - y);
  const jobs = order.map((i) => ({ line: pidLines[i], name: lineName(pidLines[i]) }));
  const sizesBySpec = new Map(), usedNozzles = new Map(), planned = [];
  await eachJob(jobs, "Planning", async (job) => {
    const built = await lineArgs(job.line, sizesBySpec, usedNozzles);
    const args = { ...built.args, preview: true };
    if (planned.length) args.avoid = planned.map((p) => ({ name: p.name, points: p.route.points, od: p.route.pipeOD }));
    const r = await tool("p3d_route_between", args, true);
    job.args = built.args;
    job.notes = [...built.notes, ...(r.warnings || [])];
    job.route = r.route;
    for (const e of built.ends) usedNozzles.set(`${e.handle}|${e.port}`, job.name);
    planned.push(job);
  });
  showBatch(jobs, false);
}

async function connectPlanned(jobs) {
  const ready = jobs.filter((j) => j.route);
  if (!ready.length || busy) return;
  if (!window.confirm(`Draw ${ready.length} ${ready.length === 1 ? "pipe" : "pipes"} into the open model: ${ready.map((j) => j.name).join(", ")}?`)) return;
  await eachJob(ready, "Routing", async (job) => {
    const r = await tool("p3d_route_between", { ...job.args, points: job.route.points, preview: false }, true);
    job.created = (r.created || []).map((c) => c.handle).filter(Boolean);
    job.notes = [...(r.warnings || []), ...(r.joins || []).filter((x) => !x.ok).map((x) => `Not joined at ${x.handle} ${x.port}: ${x.detail}`)];
  });
  modelData = null;
  showBatch(jobs, true);
  await loadPoints();
}

// Runs work(job) for each, in order. One failure is recorded on its job and does not stop the rest.
async function eachJob(jobs, verb, work) {
  stopBatch = false;
  edit = null;
  setBusy(true);
  try {
    for (const [n, job] of jobs.entries()) {
      job.error = null;
      if (stopBatch) { job.error = "Not run: stopped."; job.skipped = true; continue; }
      show(`${verb} ${n + 1} of ${jobs.length}…`, {
        info: `Line ${job.name}. Each line can take a few seconds.`,
        buttons: `<button type="button" id="batchStop">Stop after this line</button>`,
      });
      $("batchStop").onclick = () => { stopBatch = true; $("batchStop").disabled = true; };
      try { await work(job); }
      catch (e) { job.error = String(e?.message ?? e); }
    }
  } finally {
    setBusy(false);
    refreshLive();
  }
}

function showBatch(jobs, drawn) {
  const done = jobs.filter((j) => (drawn ? j.created : j.route) && !j.error);
  // Each line's trouble is a warning, named by its line; the lines themselves are labelled in the view.
  const warnings = jobs.flatMap((j) => {
    if (j.error) return [`${j.name}: ${j.skipped ? "" : "failed. "}${j.error}`];
    const broken = drawn ? [] : (j.route?.rules?.checks || []).filter((c) => !c.ok).map((c) => `Preference not met: ${c.rule}. ${c.detail}`);
    return [...broken, ...(j.notes || [])].map((x) => `${j.name}: ${x}`);
  });
  const handles = drawn ? done.flatMap((j) => j.created) : [];
  show(drawn ? `Connected ${done.length} of ${jobs.length} lines` : `Planned ${done.length} of ${jobs.length} lines`, {
    info: drawn ? `${handles.length} parts drawn.` : "Nothing is drawn yet. Larger lines were planned first, and each line goes around the ones before it.",
    warnings,
    buttons: drawn ? (handles.length ? `<button type="button" id="zoomnew">Zoom to new pipe</button>` : "")
      : done.length ? `<button type="button" id="batchConnect" class="run">Connect ${done.length} planned</button>` : "",
    view: drawn ? { highlight: handles } : { routes: done.map((j) => ({ name: j.name, size: j.args.size, points: j.route.points })) },
  });
  if (!drawn && done.length) $("batchConnect").onclick = () => connectPlanned(jobs);
  if (handles.length) $("zoomnew").onclick = () => tool("p3d_zoom", { handles }).catch((e) => showError("Zoom failed", e));
}

// ------------------------------------------------------------ 3D view
// viewer3d.js (and Three.js) load only when a route is first previewed.
let modelData = null;    // model as last read from Plant 3D; cleared after a Connect
let viewer = null;
let scene3D = null;      // { mod, route(), routes, highlight } of the view on screen
// What every drawing of the view gets: the model, the chosen points, and the chosen equipment highlighted.
function sceneArgs(extra) {
  const chosen = [eq.handle(), parts.handle()].filter(Boolean);
  return { ...modelData, picks: chosenPoints(), ...extra, highlight: [...(extra.highlight || []), ...chosen] };
}
function redraw3D(extra = {}) {
  if (!viewer || !scene3D || !modelData) return;
  scene3D.mod.buildModelScene(viewer, sceneArgs({ route: scene3D.route(), routes: scene3D.routes, highlight: scene3D.highlight, keepCamera: true, ...extra }));
}
// Every 3D drawing of the project. Where that cannot be read (an
// older plugin, say) the open drawing alone is shown.
let modelLoading = null;
function readModel(mod, onProgress) {
  return modelLoading ||= (async () => {
    try { return await loadProjectModel((name, args) => tool(name, args), onProgress, { forRouting: true }); }
    catch (e) {
      const own = await mod.loadModelData((name, args) => tool(name, args));
      return { ...own, failed: [{ drawing: "the other drawings", error: e?.message ?? String(e) }] };
    }
  })().finally(() => { modelLoading = null; });
}
// Drawings of the project the view could not show (fully): warnings for the bar.
function modelWarnings() {
  const d = modelData?.drawings || [];
  return [
    ...(modelData?.failed || []).map((f) => `Could not read ${f.drawing}: ${f.error}`),
    ...d.filter((y) => y.truncated).map((x) => `${x.drawing} is too large to show completely.`),
  ];
}
// A pick in a drawing that is not open has no handle Plant 3D could zoom to or edit.
const inOpenDrawing = (handle) => !String(handle).includes("|");

async function show3D(host, { route = () => null, routes = [], highlight = [] } = {}) {
  if (!host) return;
  try {
    const mod = await import("./viewer3d.js");
    if (!modelData) {
      host.innerHTML = `<p class="meta v3d-reading">Reading the project's models…</p>`;
      const note = host.querySelector(".v3d-reading");
      modelData = await readModel(mod, (text) => { if (note.isConnected) note.textContent = text; });
      eq.modelChanged();
    }
    if (!host.isConnected) return;     // the result changed while the model was read
    viewer?.dispose();
    viewer = mod.createViewer(host, {
      onPick: (meta, btns, point) => {
        eq.pickButtons(meta, btns);
        // A nozzle, or the body of a piece of equipment, can be chosen as an end of the new pipe.
        const part = meta?.handle && btns && inOpenDrawing(meta.handle) ? items.find((p) => p.handle === meta.handle) : null;
        if (part && meta.port) {
          const port = part.ports.find((q) => q.name === meta.port.name);
          if (port && !port.connected) offerPoints(btns, part, [port]);
          else if (port) btns.insertAdjacentHTML("beforeend", `<span class="meta">Already connected.</span>`);
        } else if (part?.type === "Equipment") {
          offerPoints(btns, part, part.ports.filter((q) => !q.connected));
        }
        // A pipe, elbow, flange, valve ...: its properties in the pane, as for equipment.
        const piece = meta?.handle && btns ? modelData?.parts?.parts?.find((p) => p.handle === meta.handle) : null;
        if (piece && piece.type !== "Equipment" && piece.handle !== parts.handle()) {
          const pb = Object.assign(document.createElement("button"), { type: "button", textContent: `Properties of ${piece.Tag || piece.ShortDescription || piece.type}` });
          pb.onclick = () => { if (eq.clear()) parts.show({ handle: piece.handle, rowId: piece.rowId, drawing: piece.drawing, type: piece.type }); };
          btns.append(pb);
        }
        if (meta?.pipe && btns && inOpenDrawing(meta.pipe.handle)) {
          const t = Object.assign(document.createElement("button"), { type: "button", textContent: "Add tee here" });
          t.onclick = () => teeForm(meta.pipe, point);
          btns.append(t);
        }
        if (!meta?.handle || !btns || !inOpenDrawing(meta.handle)) return;
        const b = Object.assign(document.createElement("button"), { type: "button", textContent: "Zoom in Plant 3D" });
        b.onclick = () => tool("p3d_zoom", { handles: [meta.handle] }).catch((e) => showError("Zoom failed", e));
        btns.append(b);
      },
      onRefresh: async () => {
        modelData = await readModel(mod);
        eq.modelChanged();
        mod.buildModelScene(viewer, sceneArgs({ route: route(), routes, highlight, keepCamera: true }));
      },
    });
    scene3D = { mod, route, routes, highlight };
    const eqBox = eq.handle() && modelData.extents?.items?.find((x) => x.handle === eq.handle());
    mod.buildModelScene(viewer, sceneArgs({ route: route(), routes, highlight, frame: route() ? null : eqBox }));
    renderMessage();
  } catch (e) {
    host.innerHTML = `<p class="meta">3D view not available: ${esc(e?.message ?? e)}</p>`;
  }
}

// ------------------------------------------------------------ equipment (list on the left, properties on the right)
const eq = createEquipmentPanel(
  { list: $("eqList"), filter: $("eqFilter"), meta: $("listMeta"), reload: $("eqReload"), props: $("props"), propsMeta: $("propsMeta"), propsPane: $("propsPanel") },
  {
    tool,
    model: () => modelData,
    refreshLive: () => refreshLive(),
    onFocus: focusEquipment,
    onSaved: () => { loadPoints(); readModelAgain(); },
    onReload: () => readModelAgain(),
    beforeSelect: () => parts.clear(),
  });

// ------------------------------------------------------------ piping parts (properties in the same pane)
const parts = createPartPanel(
  { props: $("props"), propsMeta: $("propsMeta"), propsPane: $("propsPanel") },
  { tool, onFocus: () => redraw3D(), onSaved: () => readModelAgain(), refreshLive: () => refreshLive() });

/** Chosen equipment: highlight it in the view and point the camera at it. */
function focusEquipment(handle) {
  if (!resultEl.querySelector(".v3d-host")) { show("Route preview", { info: IDLE_INFO, view: true }); return; }
  const box = handle && modelData?.extents?.items?.find((x) => x.handle === handle);
  redraw3D(box ? { frame: box } : {});
}

/** Reads every model drawing again (after a save or Refresh) and redraws what is on screen. */
function readModelAgain() {
  modelData = null;
  const host = resultEl.querySelector(".v3d-host");
  if (!host) return;
  const keep = scene3D || { route: () => null, routes: [], highlight: [] };
  viewer?.dispose();
  viewer = null;
  show3D(host, keep);
}

// ------------------------------------------------------------ output helpers
// The preview area is one bar (title, a message, buttons) over the 3D view, and nothing else.
// The message is the warnings when there are any (the first, the rest unfold), else a line of guidance.
const IDLE_INFO = "Choose Point A and Point B (or click a nozzle in the view), then Preview route or Connect. The pipe is routed around obstacles.";
let message = { warnings: [], info: "", error: false };

/** view: true for the model, or show3D's options; leave it out for no view (while a batch runs). */
function show(title, { info = "", warnings = [], error = false, buttons = "", view = null } = {}) {
  viewer?.dispose();
  viewer = null;
  resultEl.className = "result" + (error ? " err" : "");
  resultEl.innerHTML = `<div class="head rp-bar"><strong class="rp-title">${esc(title)}</strong><div class="rp-msg" aria-live="polite"></div>` +
    `${buttons ? `<span class="btns">${buttons}</span>` : ""}</div>${view ? `<div class="v3d-host"></div>` : ""}`;
  message = { warnings, info, error };
  renderMessage();
  if (view) show3D(resultEl.querySelector(".v3d-host"), view === true ? {} : view);
}
function setMessage(patch) {
  message = { ...message, ...patch };
  renderMessage();
}
function renderMessage() {
  const el = resultEl.querySelector(".rp-msg");
  if (!el) return;
  const warnings = [...message.warnings, ...modelWarnings()].filter(Boolean);
  if (!warnings.length) {
    el.innerHTML = message.info ? `<span class="rp-info" title="${esc(message.info)}">${esc(message.info)}</span>` : "";
    return;
  }
  const cls = `rp-warn${message.error ? " err" : ""}`;
  if (warnings.length === 1 && warnings[0].length <= 90) {
    el.innerHTML = `<span class="${cls}">${esc(warnings[0])}</span>`;
    return;
  }
  const count = warnings.length > 1 ? `<span class="rp-more">${warnings.length} warnings:</span> ` : "";
  el.innerHTML = `<details class="${cls}"><summary title="Show all">${count}${esc(warnings[0])}</summary><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></details>`;
}
/** A failure: said in the bar, over the view that is on screen (or the model). */
function showError(title, e) {
  const text = String(e?.message ?? e);
  if (!resultEl.querySelector(".v3d-host")) return show(title, { warnings: [text], error: true, view: true });
  resultEl.querySelector(".rp-title").textContent = title;
  resultEl.className = "result err";
  setMessage({ warnings: [text], error: true });
}
const fmtNum = (v) => (typeof v === "number" ? (Math.round(v * 100) / 100).toLocaleString() : v ?? "");
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function setBusy(b) {
  busy = b;
  for (const id of ["preview", "connect", "reload"]) $(id).disabled = b;
  const batch = $("previewPicked");
  if (batch) batch.disabled = b || !picked.size;
}

// ------------------------------------------------------------ wiring
for (const side of ["A", "B"]) {
  $("part" + side).onchange = () => { fillPorts(side); dropStaleLineNumber(); redraw3D(); };
  $("port" + side).onchange = () => { describePort(side); dropStaleLineNumber(); redraw3D(); };
}
$("scopeOpen").checked = recall("scopeOpen") === "1";
$("scopeOpen").onchange = () => { remember("scopeOpen", $("scopeOpen").checked ? "1" : "0"); loadPoints(); };
$("spec").onchange = () => loadSizes();
$("size").onchange = () => { userPickedSize = true; };
$("reload").onclick = () => loadPoints();
$("preview").onclick = () => run(true);
$("connect").onclick = () => run(false);
$("loadLines").onclick = () => { $("linelist").open = true; loadLines(); };   // an explicit click expands it; the automatic reload does not
$("connectPanel").open = recall("connectOpen") !== "0";
$("connectPanel").addEventListener("toggle", () => remember("connectOpen", $("connectPanel").open ? "1" : "0"));
for (const [id, key] of [["eqPanel", "eqOpen"], ["propsPanel", "propsOpen"]]) {
  $(id).open = recall(key) !== "0";
  $(id).addEventListener("toggle", () => remember(key, $(id).open ? "1" : "0"));
}
$("linelist").open = recall("linesOpen") !== "0";
$("linelist").addEventListener("toggle", () => remember("linesOpen", $("linelist").open ? "1" : "0"));

eq.load();
await loadPoints();
updateConnectSummary();
await loadSpecs();
// Show the model in the preview area right away (unless the drawing could not be read).
if (items.length) show("Route preview", { info: IDLE_INFO, view: true });
if (recall("linesLoaded") === "1") loadLines();
