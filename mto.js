// MTO: the 3D parts of the open drawing, counted by type, description, spec and size,
// or listed one by one. Reads p3d_model_list_parts, the same call as Actions > 3D parts.
import { HOSTED, waitForConnector } from "./api.js";
import { startLive } from "./live.js";

const $ = (id) => document.getElementById(id);
let busy = false;
await waitForConnector();
const refreshLive = startLive($("live"), () => !busy);

const LIMIT = 2000; // the most p3d_model_list_parts returns in one call
let parts = [];
let total = 0;
let view = localStorage.getItem("p3d.mto.view") === "parts" ? "parts" : "summary";

const text = (v) => (v === null || v === undefined ? "" : String(v).trim());
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pos = (v) => (Array.isArray(v) ? v.map((x) => Math.round(x * 1000) / 1000).join(", ") : text(v));
const byText = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });

// What each view shows. `get` returns the cell text; `num` right-aligns it.
const SUMMARY_COLS = [
  { key: "type", label: "Type" },
  { key: "description", label: "Description" },
  { key: "spec", label: "Spec" },
  { key: "size", label: "Size" },
  { key: "qty", label: "Qty", num: true },
];
const PARTS_COLS = [
  { key: "handle", label: "Handle", zoom: true },
  { key: "type", label: "Type" },
  { key: "description", label: "Description" },
  { key: "spec", label: "Spec" },
  { key: "size", label: "Size" },
  { key: "line", label: "Line number" },
  { key: "position", label: "Position", num: true },
];

const normalized = () => parts.map((p) => ({
  handle: text(p.handle),
  type: text(p.type),
  description: text(p.ShortDescription) || text(p.PartFamilyLongDesc),
  spec: text(p.Spec),
  size: text(p.Size),
  line: text(p.LineNumberTag),
  position: pos(p.center),
}));

function summarize(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = [r.type, r.description, r.spec, r.size].join("\u0001");
    const g = groups.get(key) || { type: r.type, description: r.description, spec: r.spec, size: r.size, qty: 0 };
    g.qty++;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) =>
    byText(a.type, b.type) || byText(a.description, b.description) || byText(a.spec, b.spec) || byText(a.size, b.size));
}

function current() {
  const rows = view === "summary" ? summarize(normalized()) : normalized().sort((a, b) => byText(a.type, b.type) || byText(a.handle, b.handle));
  return { cols: view === "summary" ? SUMMARY_COLS : PARTS_COLS, rows };
}

function render() {
  for (const [id, v] of [["viewSummary", "summary"], ["viewParts", "parts"]]) $(id).setAttribute("aria-pressed", String(view === v));
  const { cols, rows } = current();
  const wrap = $("tablewrap");
  if (!rows.length) {
    wrap.innerHTML = `<div class="placeholder"><strong>No 3D parts found</strong><p>Open a 3D piping drawing in Plant 3D, then press Refresh.</p></div>`;
    return;
  }
  wrap.innerHTML = `<table><thead><tr>${cols.map((c) => `<th scope="col"${c.num ? ' class="num"' : ""}>${esc(c.label)}</th>`).join("")}</tr></thead><tbody>` +
    rows.map((r) => `<tr>${cols.map((c) =>
      `<td class="${c.num ? "num" : ""}${c.zoom ? " handle" : ""}">${esc(r[c.key] ?? "")}${c.zoom && r.handle ? ` <button type="button" class="zoom" data-handle="${esc(r.handle)}" title="Zoom to this object in Plant 3D">Zoom</button>` : ""}</td>`).join("")}</tr>`).join("") +
    `</tbody>${view === "summary" ? `<tfoot><tr><td colspan="${cols.length - 1}">Total</td><td class="num">${rows.reduce((n, r) => n + r.qty, 0)}</td></tr></tfoot>` : ""}</table>`;
  for (const b of wrap.querySelectorAll("button.zoom")) b.onclick = () => zoomTo(b.dataset.handle);
  applyFilter();
}

function applyFilter() {
  const q = $("filter").value.trim().toLowerCase();
  let qty = 0;
  for (const tr of document.querySelectorAll("#tablewrap tbody tr")) {
    tr.hidden = !!q && !tr.textContent.toLowerCase().includes(q);
    // The summary's last column is the quantity; the total follows the filter.
    if (!tr.hidden && view === "summary") qty += Number(tr.cells[tr.cells.length - 1].textContent) || 0;
  }
  const total = document.querySelector("#tablewrap tfoot td.num");
  if (total) total.textContent = qty;
}

function describe() {
  const n = parts.length;
  const meta = $("meta");
  meta.classList.remove("warn");
  meta.textContent = `${n.toLocaleString()} ${n === 1 ? "part" : "parts"} in the open drawing.`;
  if (total > n) {
    // A take-off from part of the drawing would silently under-count, so say so plainly.
    meta.classList.add("warn");
    meta.textContent += ` Only the first ${n.toLocaleString()} of ${total.toLocaleString()} could be read at once, so these quantities are incomplete.`;
  }
}

async function load() {
  if (busy) return;
  busy = true;
  $("refresh").disabled = true;
  document.body.style.cursor = "progress";
  $("meta").textContent = "Reading the 3D parts from Plant 3D…";
  try {
    const res = await fetch("/api/tool", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "p3d_model_list_parts", args: { limit: LIMIT } }),
    }).then((r) => r.json());
    if (!res.ok) throw new Error(res.error);
    parts = res.result.parts || [];
    total = res.result.total ?? parts.length;
    describe();
    render();
  } catch (e) {
    parts = [];
    $("meta").textContent = `Could not read the 3D parts: ${e?.message ?? e}`;
    $("tablewrap").innerHTML = "";
  } finally {
    busy = false;
    $("refresh").disabled = false;
    document.body.style.cursor = "";
    refreshLive();
  }
}

async function zoomTo(handle) {
  const res = await fetch("/api/tool", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "p3d_zoom", args: { handles: [handle] } }),
  }).then((r) => r.json()).catch((e) => ({ ok: false, error: e.message }));
  if (!res.ok) $("meta").textContent = `Zoom failed: ${res.error}`;
}

function toCsv({ cols, rows }) {
  const q = (s) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return "﻿" + [cols.map((c) => q(c.label)).join(","), ...rows.map((r) => cols.map((c) => q(String(r[c.key] ?? ""))).join(","))].join("\r\n");
}

$("viewSummary").onclick = () => { view = "summary"; localStorage.setItem("p3d.mto.view", view); render(); };
$("viewParts").onclick = () => { view = "parts"; localStorage.setItem("p3d.mto.view", view); render(); };
$("filter").oninput = applyFilter;
$("refresh").onclick = load;
$("csv").onclick = () => {
  const a = Object.assign(document.createElement("a"), {
    href: URL.createObjectURL(new Blob([toCsv(current())], { type: "text/csv" })),
    download: view === "summary" ? "mto-summary.csv" : "mto-parts.csv",
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

await load();
