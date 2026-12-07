// Piping Specs: the project's spec sheets and, for the one you pick, which sizes each part type offers.
// Reads p3d_list_specs and p3d_spec_sizes; nothing here changes the drawing.
import { waitForConnector } from "./api.js";
import { startLive } from "./live.js";

const $ = (id) => document.getElementById(id);
let busy = false;
await waitForConnector();
const refreshLive = startLive($("live"), () => !busy);

// Part types a spec sheet normally holds. A type the spec does not have simply reports "no parts".
const PART_TYPES = ["Pipe", "Elbow", "Tee", "Cross", "Reducer", "Cap", "Coupling", "Union", "Bushing", "Nipple", "Olet", "Flange", "Gasket", "Bolt", "Valve", "Instrument", "Plug"];

let units = "in";
let specs = [];
let selected = localStorage.getItem("p3d.specs.selected") || "";
const cache = new Map();       // spec -> { rows: Map(partType -> number[]), error }
let token = 0;                  // a newer selection cancels an older read

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function tool(name, args = {}) {
  const r = await fetch("/api/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, args }),
  }).then((x) => x.json());
  if (!r.ok) throw new Error(r.error || "Request failed");
  return r.result;
}

// ------------------------------------------------------------ sizes
function fraction(v) {
  const whole = Math.floor(v + 1e-9), rest = v - whole;
  const fr = [[1 / 8, "1/8"], [1 / 4, "1/4"], [3 / 8, "3/8"], [1 / 2, "1/2"], [5 / 8, "5/8"], [3 / 4, "3/4"], [7 / 8, "7/8"]]
    .find(([f]) => Math.abs(f - rest) < 1e-3);
  if (rest < 1e-3) return `${whole}"`;
  if (!fr) return `${v}"`;
  return whole ? `${whole} ${fr[1]}"` : `${fr[1]}"`;
}
const sizeText = (nd) => (units === "mm" ? String(nd) : fraction(nd));

// ------------------------------------------------------------ spec list
async function loadSpecs() {
  $("specsMeta").textContent = "Reading the project's spec sheets…";
  $("reload").disabled = true;
  try {
    const r = await tool("p3d_list_specs");
    specs = r.specs || [];
    $("specsMeta").textContent = `${specs.length} ${specs.length === 1 ? "spec" : "specs"}` + (r.specFolder ? ` in ${r.specFolder}` : "") + ".";
    $("specsMeta").title = r.specFolder || "";
    if (!specs.length) $("specsMeta").textContent = "No spec sheets were found for this project.";
  } catch (e) {
    specs = [];
    $("specsMeta").textContent = `Could not read the specs: ${e?.message ?? e}`;
  } finally {
    $("reload").disabled = false;
  }
  renderList();
  if (!specs.includes(selected)) selected = "";
  if (selected) await choose(selected);
}

function renderList() {
  const q = $("specFilter").value.trim().toLowerCase();
  const list = $("specList");
  list.innerHTML = specs
    .filter((s) => !q || s.toLowerCase().includes(q))
    .map((s) => `<li><button type="button" data-spec="${esc(s)}" aria-pressed="${s === selected}">${esc(s)}</button></li>`)
    .join("");
  for (const b of list.querySelectorAll("button")) b.onclick = () => choose(b.dataset.spec);
}

// ------------------------------------------------------------ one spec
async function readType(spec, entry, type) {
  try {
    const r = await tool("p3d_spec_sizes", { spec, partType: type });
    entry.rows.set(type, (r.nominalDiameters || []).slice().sort((a, b) => a - b));
  } catch (e) {
    const msg = String(e?.message ?? e);
    if (/has no parts of type/i.test(msg)) entry.rows.set(type, []);
    else throw e;
  }
}

async function choose(spec) {
  selected = spec;
  localStorage.setItem("p3d.specs.selected", spec);
  renderList();
  $("specTitle").textContent = spec;
  $("csv").disabled = true;
  const mine = ++token;

  let entry = cache.get(spec);
  if (!entry) {
    entry = { rows: new Map(), error: "" };
    cache.set(spec, entry);
  }
  const missing = PART_TYPES.filter((t) => !entry.rows.has(t));
  if (missing.length) {
    busy = true;
    document.body.style.cursor = "progress";
    try {
      await ensureUnits();
      for (let i = 0; i < missing.length; i++) {
        if (mine !== token) return;                       // another spec was picked meanwhile
        $("meta").textContent = `Reading ${missing[i]} sizes… (${i + 1} of ${missing.length})`;
        await readType(spec, entry, missing[i]);
      }
      entry.error = "";
    } catch (e) {
      entry.error = String(e?.message ?? e);
      cache.delete(spec);                                  // try again next time
    } finally {
      busy = false;
      document.body.style.cursor = "";
      refreshLive();
    }
  }
  if (mine !== token) return;
  render(spec, entry);
}

let unitsKnown = false;
async function ensureUnits() {
  if (unitsKnown) return;
  try {
    units = (await tool("p3d_list_connection_points", { limit: 1 })).units || "in";
  } catch { /* no 3D drawing open: show sizes as inches */ }
  unitsKnown = true;
}

function view(entry) {
  const types = [...entry.rows.keys()].filter((t) => entry.rows.get(t).length);
  const all = [...new Set(types.flatMap((t) => entry.rows.get(t)))].sort((a, b) => a - b);
  return { types, sizes: all };
}

function render(spec, entry) {
  const wrap = $("tablewrap");
  if (entry.error) {
    $("meta").textContent = `Could not read ${spec}: ${entry.error}`;
    wrap.innerHTML = "";
    return;
  }
  const { types, sizes } = view(entry);
  if (!types.length) {
    $("meta").textContent = `${spec} has no parts of the usual types.`;
    wrap.innerHTML = `<div class="placeholder"><strong>Nothing to show</strong><p>Add a part type above if this spec uses a different name.</p></div>`;
    return;
  }
  $("meta").textContent = `${types.length} part ${types.length === 1 ? "type" : "types"}, ${sizes.length} ${sizes.length === 1 ? "size" : "sizes"}` +
    ` (${sizeText(sizes[0])} to ${sizeText(sizes[sizes.length - 1])}). A dot means the spec has that part in that size.`;
  const head = `<th scope="col">Part type</th>${sizes.map((s) => `<th scope="col" class="num">${esc(sizeText(s))}</th>`).join("")}<th scope="col" class="num">Sizes</th>`;
  const body = types.map((t) => {
    const have = new Set(entry.rows.get(t).map((x) => x.toFixed(4)));
    return `<tr><th scope="row">${esc(t)}</th>${sizes.map((s) => `<td class="dot">${have.has(s.toFixed(4)) ? '<span title="Available">●</span>' : ""}</td>`).join("")}<td class="num">${entry.rows.get(t).length}</td></tr>`;
  }).join("");
  wrap.innerHTML = `<table class="specmatrix"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  $("csv").disabled = false;
}

// ------------------------------------------------------------ extra part types, CSV
async function addType() {
  const type = $("extraType").value.trim();
  const entry = cache.get(selected);
  if (!type || !entry || busy) return;
  busy = true;
  $("meta").textContent = `Reading ${type} sizes…`;
  try {
    await readType(selected, entry, type);
    if (!entry.rows.get(type).length) $("meta").textContent = `${selected} has no parts of type '${type}'.`;
    else { $("extraType").value = ""; render(selected, entry); }
  } catch (e) {
    $("meta").textContent = `Could not read ${type}: ${e?.message ?? e}`;
  } finally {
    busy = false;
  }
}

function csv() {
  const entry = cache.get(selected);
  if (!entry) return;
  const { types, sizes } = view(entry);
  const q = (s) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const lines = [["Part type", ...sizes.map((s) => sizeText(s))].map(q).join(",")];
  for (const t of types) {
    const have = new Set(entry.rows.get(t).map((x) => x.toFixed(4)));
    lines.push([t, ...sizes.map((s) => (have.has(s.toFixed(4)) ? "x" : ""))].map(q).join(","));
  }
  const a = Object.assign(document.createElement("a"), {
    href: URL.createObjectURL(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv" })),
    download: `spec-${selected.replace(/\W+/g, "-").toLowerCase()}.csv`,
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

$("specFilter").oninput = renderList;
$("reload").onclick = () => { cache.clear(); loadSpecs(); };
$("addType").onclick = addType;
$("extraType").onkeydown = (e) => { if (e.key === "Enter") addType(); };
$("csv").onclick = csv;

await loadSpecs();
