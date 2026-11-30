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
  [p.name, p.connected ? "connected" : "open", p.nominalDiameter != null && sizeText(p.nominalDiameter), p.endType, p.direction]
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

await loadPoints();
await loadSpecs();
