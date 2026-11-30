// Connect points: pick Point A and Point B (equipment + connection point), then route a pipe between them.
// Calls the bridge tools directly through the local backend. No Claude API and no API key.
import { HOSTED, waitForConnector } from "./api.js";
import { startLive } from "./live.js";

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
      show("No equipment found", `<p class="meta">The active drawing has no equipment with connection points. Open a 3D model drawing, or tick “Also list pipes and fittings with open ends”.</p>`);
  } catch (e) {
    showError("Could not read the drawing", e);
  } finally {
    setBusy(false);
  }
}

function fillParts(side) {
  const sel = $("part" + side);
  const keep = sel.value || recall("part" + side);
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
  if (keep && items.some((p) => p.handle === keep)) sel.value = keep;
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

function describePort(side) {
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
    flanges: $("flanges").checked ? "auto" : "none",
    joinEnds: $("joinEnds").checked,
  };
  for (const k of ["clearance", "cellSize", "margin", "insulation"]) {
    const v = $(k).value.trim();
    if (v !== "") args[k] = Number(v);
  }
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
  show(preview ? "Planning route…" : "Routing pipe…", `<p class="meta">${esc(what)}, ${esc(args.spec)} ${esc(args.size)}. This can take a few seconds in a busy model.</p>`);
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

function renderResult(r, what, preview) {
  const route = r.route || {};
  const u = r.units || route.units || units;
  const len = r.length ?? route.length;
  const elbows = r.elbowCount ?? route.elbowCount;
  let html = `<p><strong>${esc(what)}</strong></p>
    <table><tbody>
      <tr><th>Length</th><td>${esc(fmtNum(len))} ${esc(u)}</td></tr>
      <tr><th>Elbows</th><td>${esc(elbows)}</td></tr>
      <tr><th>Points</th><td>${(route.points || []).length}</td></tr>
      ${preview ? "" : `<tr><th>Parts created</th><td>${(r.created || []).length}</td></tr>`}
    </tbody></table>`;
  if (r.notes?.length) html += list("Notes", r.notes);
  if (r.flanges?.length) html += list("Flanges", r.flanges.map((f) => `${f.at}: ${f.handle} ${f.part || ""}`));
  if (r.joins?.length) html += list("Joins", r.joins.map((j) => `${j.ok ? "✓" : "✗"} ${j.handle} ${j.port}: ${j.detail}`));
  if (r.warnings?.length) html += list("Warnings", r.warnings, "warn");
  if (r.steps?.length) html += `<details><summary>Steps</summary><pre>${esc(r.steps.join("\n"))}</pre></details>`;
  html += `<details><summary>Raw result</summary><pre>${esc(JSON.stringify(r, null, 2))}</pre></details>`;
  const handles = (r.created || []).map((c) => c.handle).filter(Boolean);
  show(preview ? "Route preview" : "Pipe routed", html, preview ? `<button type="button" id="goconnect" class="run">Connect</button>` :
    handles.length ? `<button type="button" id="zoomnew">Zoom to new pipe</button>` : "");
  if (preview) $("goconnect").onclick = () => run(false);
  else if (handles.length) $("zoomnew").onclick = () => tool("p3d_zoom", { handles }).catch((e) => showError("Zoom failed", e));
}

// ------------------------------------------------------------ P&ID line list
// Lines come from every P&ID drawing in the project (p3d_pid_line_list). Each end (equipment tag +
// nozzle tag) is matched to an equipment port in the open 3D model, whose ports carry their nozzle tag.
let pidLines = null;
let activeLine = null;

async function loadLines() {
  const btn = $("loadLines");
  btn.disabled = true;
  $("linesMeta").textContent = "Reading the P&ID project database…";
  try {
    const r = await tool("p3d_pid_line_list");
    pidLines = r.lines || [];
    const dwgs = (r.drawings || []).join(", ");
    $("linesMeta").textContent = `${pidLines.length} ${pidLines.length === 1 ? "line" : "lines"}` +
      (dwgs ? ` from ${dwgs}` : "") + "." + unconnectedNote(r.note);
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

// "9 line segment(s) with no equipment..." from the plugin, said plainly.
function unconnectedNote(note) {
  const n = Number(String(note ?? "").match(/^(\d+)/)?.[1]);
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
  if (problems.length) { status = "missing"; label = "Not in this model"; }
  else if (connected.length) { status = "done"; label = "Already connected"; }
  return { a, b, problems, connected, notes, status, label };
}

function renderLines() {
  const host = $("lines");
  if (!pidLines) return;
  if (!pidLines.length) {
    host.innerHTML = `<p class="meta">No pipe lines with equipment at their ends were found in the project's P&amp;ID drawings.</p>`;
    return;
  }
  const endText = (e, fallback) => e?.equipment ? `${e.equipment}${e.nozzle ? " " + e.nozzle : ""}` : (fallback || "–");
  const rows = pidLines.map((line, i) => {
    const st = lineState(line);
    const why = [...st.problems, ...(st.connected.length ? [`Already connected at ${st.connected.join(" and ")}`] : []), ...st.notes];
    return `<tr class="${activeLine === i ? "active" : ""}">
      <td><strong>${esc(line.lineNumber || "–")}</strong><div class="sub">${esc(line.tag || "")}</div></td>
      <td class="num">${esc(line.size || "")}</td>
      <td>${esc(line.spec || "")}</td>
      <td>${esc(endText(line.from, line.fromText))}</td>
      <td>${esc(endText(line.to, line.toText))}</td>
      <td><span class="chip ${st.status}">${esc(st.label)}</span>${why.length ? `<div class="sub">${why.map(esc).join("<br>")}</div>` : ""}</td>
      <td><button type="button" class="use" data-i="${i}" ${st.status === "ready" ? "" : "disabled"}>Use</button></td>
    </tr>`;
  }).join("");
  host.innerHTML = `<div class="tablewrap"><table>
    <thead><tr><th scope="col">Line</th><th scope="col">Size</th><th scope="col">Spec</th><th scope="col">From</th><th scope="col">To</th><th scope="col">In this model</th><th scope="col"><span class="sr-only">Action</span></th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
  for (const b of host.querySelectorAll("button.use")) b.onclick = () => useLine(Number(b.dataset.i));
}

async function useLine(i) {
  const line = pidLines[i];
  const st = lineState(line);
  if (st.status !== "ready") return;
  activeLine = i;
  // Point A = P&ID "From", Point B = "To" (the P&ID flow direction).
  for (const [side, m] of [["A", st.a], ["B", st.b]]) {
    $("part" + side).value = m.part.handle;
    fillPorts(side);
    $("port" + side).value = m.port.name;
    describePort(side);
  }
  const specOpt = [...$("spec").options].find((o) => norm(o.value) === norm(line.spec));
  if (specOpt && $("spec").value !== specOpt.value) { $("spec").value = specOpt.value; await loadSizes(); }
  const nd = sizeNumber(line.size);
  const sizeOpt = [...$("size").options].find((o) => !Number.isNaN(nd) && Math.abs(Number(o.dataset.nd) - nd) < 1e-6);
  if (sizeOpt) { $("size").value = sizeOpt.value; userPickedSize = true; }
  renderLines();

  const lines = [
    `${line.from.equipment} ${line.from.nozzle} → ${line.to.equipment} ${line.to.nozzle}`,
    `${line.size || "?"} ${line.spec || "?"}${line.service ? `, service ${line.service}` : ""}${line.drawing ? `, from ${line.drawing}` : ""}`,
  ];
  const warn = [...st.notes];
  if (!specOpt && line.spec) warn.push(`Spec ${line.spec} is not available here; the spec currently selected will be used.`);
  if (!sizeOpt && line.size) warn.push(`Size ${line.size} is not offered by ${$("spec").value}; check the size before connecting.`);
  show(`Line ${line.lineNumber || line.tag} ready`,
    `<p class="meta">${lines.map(esc).join("<br>")}</p>` +
    (warn.length ? list("Check before connecting", warn, "warn") : "") +
    `<p class="meta">Point A, Point B, spec and size are filled in. Preview the route, or connect it.</p>`,
    `<span class="btns"><button type="button" id="linePreview">Preview route</button><button type="button" id="lineConnect" class="run">Connect</button></span>`);
  $("linePreview").onclick = () => run(true);
  $("lineConnect").onclick = () => run(false);
  if (matchMedia("(max-width: 860px)").matches) resultEl.scrollIntoView({ behavior: "smooth" });
}

// ------------------------------------------------------------ output helpers
function show(title, body, extra = "") {
  resultEl.className = "result";
  resultEl.innerHTML = `<div class="head"><strong>${esc(title)}</strong>${extra}</div>${body}`;
}
function showError(title, e) {
  show(title, `<p>${esc(e?.message ?? e)}</p>`);
  resultEl.className = "result err";
}
function list(title, rows, cls = "") {
  return `<h3 class="sub ${cls}">${esc(title)}</h3><ul class="plain ${cls}">${rows.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
}
const fmtNum = (v) => (typeof v === "number" ? (Math.round(v * 100) / 100).toLocaleString() : v ?? "");
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function setBusy(b) {
  busy = b;
  for (const id of ["preview", "connect", "reload"]) $(id).disabled = b;
}

// ------------------------------------------------------------ wiring
for (const side of ["A", "B"]) {
  $("part" + side).onchange = () => fillPorts(side);
  $("port" + side).onchange = () => describePort(side);
}
$("scopeOpen").checked = recall("scopeOpen") === "1";
$("scopeOpen").onchange = () => { remember("scopeOpen", $("scopeOpen").checked ? "1" : "0"); loadPoints(); };
$("spec").onchange = () => loadSizes();
$("size").onchange = () => { userPickedSize = true; };
$("reload").onclick = () => loadPoints();
$("preview").onclick = () => run(true);
$("connect").onclick = () => run(false);
$("loadLines").onclick = () => loadLines();

await loadPoints();
await loadSpecs();
if (recall("linesLoaded") === "1") loadLines();
