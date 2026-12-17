// Equipment on the Modeling page: every piece of equipment in the project (3D and P&ID
// databases) in a list, and the chosen one's properties in a pane, editable. Only properties
// change, never geometry. The 3D view belongs to the page; this panel tells it what to highlight.
import { IDENTITY, domainName, fieldLabel, valuesOf, syncIdentity, buildChanges } from "./equipmentform.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const recordKey = (r) => `${r.domain}:${r.rowId}`;
const label = (it) => (it.tag && !it.tag.includes("?") ? it.tag : "Untagged");

/**
 * el:    { list, filter, meta, reload, props, propsMeta, propsPane }
 * hooks: tool(name, args, write), model() -> the page's merged model (or null),
 *        onFocus(handle | null) when the selection changes, onSaved() after a save,
 *        onReload() when Refresh is pressed, refreshLive(),
 *        beforeSelect() (optional) -> false to keep equipment from taking the pane (a part has unsaved edits)
 */
export function createEquipmentPanel(el, hooks) {
  let items = [];            // [{ tag, records: [...] }]
  let item = null;           // the selected equipment
  let index = 0;             // which of its records is being edited
  let edits = {};            // name -> new value, for that record
  let mirror = true;         // identity changes also go to the other database
  let notice = null;         // { text, warnings, error } shown above the form after a save
  let busy = false;
  let away = false;          // the pane shows something else (a piping part) until equipment is chosen again

  const record = () => item?.records[index];
  const dirty = () => !!item && buildChanges(item, index, edits, mirror).changes.length > 0;
  const discardOk = () => !dirty() || window.confirm("Discard the changes you have not saved?");
  const drawnHere = () => item?.records.find((r) => r.inOpenDrawing);

  /** The handle of a piece of equipment in the page's model, or null when it is not drawn in 3D. */
  function modelHandle(it) {
    const model = hooks.model();
    if (!model?.find) return null;
    for (const r of it?.records || [])
      if (r.domain === "Piping") {
        const handle = model.find(r.drawing, r.rowId);
        if (handle) return handle;
      }
    return null;
  }

  // ---------------------------------------------------------- list
  function renderList() {
    const q = el.filter.value.trim().toLowerCase();
    const shown = items.filter((it) => !q ||
      [label(it), ...it.records.flatMap((r) => [r.className, r.description, r.drawing])].join(" ").toLowerCase().includes(q));
    el.list.innerHTML = shown.map((it) => {
      const first = it.records[0];
      const chips = ["Piping", "PnId"].filter((d) => it.records.some((r) => r.domain === d))
        .map((d) => `<span class="chip">${d === "Piping" ? "3D" : "P&amp;ID"}</span>`).join("");
      return `<li><button type="button" data-i="${items.indexOf(it)}" aria-pressed="${it === item}">
        <span class="eq-top"><strong>${esc(label(it))}</strong><span>${chips}</span></span>
        <span class="sub">${esc(first.className || "Equipment")}</span></button></li>`;
    }).join("") || `<li class="meta">${items.length ? "Nothing matches the filter." : "No equipment in this project."}</li>`;
    for (const b of el.list.querySelectorAll("button")) b.onclick = () => select(items[Number(b.dataset.i)]);
  }

  function select(next, recordAt) {
    if (busy || (next === item && recordAt === undefined && !away)) return;
    if (!discardOk()) return;
    if (next && hooks.beforeSelect && !hooks.beforeSelect()) return;
    away = false;
    if (next !== item) notice = null;
    const moved = next !== item;
    item = next;
    index = recordAt ?? 0;
    edits = {};
    mirror = true;
    renderList();
    renderProps();
    if (item) el.propsPane.open = true;
    if (moved) hooks.onFocus(modelHandle(item));
  }

  // ---------------------------------------------------------- properties
  function nozzleTable(r) {
    // The model's ports say whether each nozzle is connected; for a P&ID record only the database is known.
    const model = hooks.model();
    const handle = r.domain === "Piping" ? model?.find?.(r.drawing, r.rowId) : null;
    const live = handle ? model.points?.items?.find((x) => x.handle === handle) : null;
    const rows = live
      ? live.ports.map((p) => [p.nozzle || p.name, p.nominalDiameter != null ? `${p.nominalDiameter} ${model.units}` : "", p.connected ? "Connected" : "Open"])
      : r.nozzles.map((n) => [n.tag, n.size]);
    if (!rows.length) return `<p class="meta">No nozzles.</p>`;
    return `<table class="eq-nozzles"><thead><tr><th>Nozzle</th><th>Size</th>${live ? "<th>State</th>" : ""}</tr></thead><tbody>${rows
      .map((row) => `<tr>${row.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  }

  /** Why the chosen equipment is not highlighted in the view, if it is not. */
  function whereNote() {
    const model = hooks.model();
    if (!item || !model || modelHandle(item)) return "";
    const r3 = item.records.find((r) => r.domain === "Piping");
    if (!r3) return `${label(item)} is on the P&ID only. It has no 3D model yet.`;
    if (!model.find) return "";      // only the open drawing is shown
    return `${label(item)} was not found in ${r3.drawing || "any model drawing"}. Save that drawing, then press Refresh.`;
  }

  function input(f, value) {
    return `<label class="field">${esc(fieldLabel(f.name))}<input type="text" data-name="${esc(f.name)}" value="${esc(value)}"${
      f.kind === "number" || f.kind === "integer" ? ' inputmode="decimal"' : ""} autocomplete="off"></label>`;
  }

  function renderProps() {
    if (away) return;
    const pane = el.props;
    const r = record();
    el.propsMeta.textContent = item ? [label(item), r?.className, r?.drawing].filter(Boolean).join(" · ") : "Choose equipment in the list or in the view.";
    if (!r) { pane.innerHTML = `<p class="meta">Properties of the chosen equipment appear here.</p>`; return; }
    const values = { ...valuesOf(r), ...edits };
    const editable = r.fields.filter((f) => f.editable);
    const identity = editable.filter((f) => IDENTITY.includes(f.name));
    const rest = editable.filter((f) => !IDENTITY.includes(f.name));
    const filled = rest.filter((f) => f.value !== "" || f.name in edits);
    const empty = rest.filter((f) => !filled.includes(f));
    const fixed = r.fields.filter((f) => !f.editable);
    const others = item.records.filter((x) => x.domain !== r.domain);
    const sameDomain = (x) => item.records.filter((y) => y.domain === x.domain).length > 1;
    const where = whereNote();

    pane.innerHTML = `
      <div class="eq-props-top">
        ${item.records.length > 1 ? `<span class="seg" role="group" aria-label="Record">${item.records.map((x, i) =>
          `<button type="button" data-record="${i}" aria-pressed="${i === index}">${esc(domainName(x.domain))}${sameDomain(x) ? ` (${esc(x.drawing || x.rowId)})` : ""}</button>`).join("")}</span>`
          : `<p class="meta">${esc(domainName(r.domain))} record only.</p>`}
        ${drawnHere() ? `<button type="button" class="eq-zoom">Zoom in Plant 3D</button>` : ""}
      </div>
      ${where ? `<p class="meta eq-where">${esc(where)}</p>` : ""}
      ${notice ? `<div class="eq-notice${notice.error ? " err" : ""}" role="status">${esc(notice.text)}${(notice.warnings || []).map((w) => `<br>${esc(w)}`).join("")}</div>` : ""}
      <h2>Nozzles</h2>
      ${nozzleTable(r)}
      <form class="eq-form">
        <h2>Identification</h2>
        ${identity.map((f) => input(f, values[f.name])).join("") || `<p class="meta">None.</p>`}
        ${others.length && identity.length ? `<label class="field check"><input type="checkbox" class="eq-mirror"${mirror ? " checked" : ""}> <span>Also change these on the ${esc(domainName(others[0].domain))} record</span></label>` : ""}
        <h2>Properties</h2>
        ${filled.map((f) => input(f, values[f.name])).join("")}
        ${empty.length ? `<details${filled.length ? "" : " open"}><summary>Empty properties (${empty.length})</summary><div class="eq-more">${empty.map((f) => input(f, values[f.name])).join("")}</div></details>` : ""}
        ${fixed.length ? `<details><summary>Set by Plant 3D (read only)</summary><dl class="eq-fixed">${fixed.map((f) => `<dt>${esc(fieldLabel(f.name))}</dt><dd>${esc(f.value)}</dd>`).join("")}</dl></details>` : ""}
        <div class="eq-actions">
          <button type="submit" class="run eq-save">Save to project</button>
          <button type="button" class="eq-discard">Discard</button>
        </div>
      </form>`;

    for (const b of pane.querySelectorAll("button[data-record]")) b.onclick = () => select(item, Number(b.dataset.record));
    for (const x of pane.querySelectorAll("input[data-name]")) x.oninput = () => edit(x.dataset.name, x.value);
    const m = pane.querySelector(".eq-mirror");
    if (m) m.onchange = () => { mirror = m.checked; updateButtons(); };
    const zoom = pane.querySelector(".eq-zoom");
    if (zoom) zoom.onclick = () => hooks.tool("p3d_zoom", { handles: [drawnHere().handle] })
      .catch((e) => { notice = { text: `Zoom failed: ${e?.message ?? e}`, error: true }; renderProps(); });
    pane.querySelector(".eq-discard").onclick = () => { edits = {}; notice = null; renderProps(); };
    pane.querySelector(".eq-form").onsubmit = (e) => { e.preventDefault(); save(); };
    updateButtons();
  }

  function edit(name, value) {
    const linked = syncIdentity({ ...valuesOf(record()), ...edits }, name, value);
    edits[name] = value;
    for (const [other, v] of Object.entries(linked)) {
      edits[other] = v;
      const x = el.props.querySelector(`input[data-name="${CSS.escape(other)}"]`);
      if (x) x.value = v;
    }
    updateButtons();
  }

  function updateButtons() {
    const changed = dirty();
    const original = valuesOf(record());
    for (const x of el.props.querySelectorAll("input[data-name]"))
      x.classList.toggle("changed", x.value.trim() !== (original[x.dataset.name] ?? ""));
    const save = el.props.querySelector(".eq-save"), discard = el.props.querySelector(".eq-discard");
    if (save) save.disabled = busy || !changed;
    if (discard) discard.disabled = busy || !changed;
  }

  async function save() {
    if (busy) return;
    const { changes, lines } = buildChanges(item, index, edits, mirror);
    if (!changes.length) return;
    if (!window.confirm(`Change ${label(item)} in the project database?\n\n${lines.join("\n")}`)) return;
    busy = true;
    updateButtons();
    try {
      const result = await hooks.tool("p3d_set_equipment_properties", { changes }, true);
      edits = {};
      notice = { text: `Saved ${result.updated.length} ${result.updated.length === 1 ? "value" : "values"}.`, warnings: result.warnings };
      busy = false;
      await load();
      hooks.onSaved();     // tags in the 3D view and in the connection points may have changed
    } catch (e) {
      busy = false;
      notice = { text: `Not saved. ${e?.message ?? e}`, error: true };
      renderProps();
    } finally {
      busy = false;
      hooks.refreshLive?.();
    }
  }

  // ---------------------------------------------------------- loading
  async function load() {
    if (busy) return;
    busy = true;
    el.reload.disabled = true;
    el.meta.textContent = "Reading the project…";
    const keep = record() && recordKey(record());
    try {
      const result = await hooks.tool("p3d_list_equipment");
      items = result.equipment || [];
      const in3d = items.filter((it) => it.records.some((r) => r.domain === "Piping")).length;
      const onPid = items.filter((it) => it.records.some((r) => r.domain === "PnId")).length;
      el.meta.textContent = `${items.length} in the project: ${in3d} in 3D, ${onPid} on P&IDs.`;
      item = items.find((it) => it.records.some((r) => recordKey(r) === keep)) || null;
      index = item ? item.records.findIndex((r) => recordKey(r) === keep) : 0;
      if (!item) edits = {};
    } catch (e) {
      items = [];
      item = null;
      edits = {};
      el.meta.textContent = `Could not read the equipment: ${e?.message ?? e}`;
    } finally {
      busy = false;
      el.reload.disabled = false;
    }
    renderList();
    renderProps();
  }

  el.reload.onclick = async () => {
    if (!discardOk()) return;
    edits = {};
    notice = null;
    await load();
    hooks.onReload();
  };
  el.filter.oninput = renderList;
  window.addEventListener("beforeunload", (e) => { if (dirty()) e.preventDefault(); });

  return {
    load,
    /** Gives the pane up to something else (a piping part). False if the user kept unsaved edits. */
    clear() {
      if (busy || !discardOk()) return false;
      item = null;
      edits = {};
      notice = null;
      away = true;
      renderList();
      return true;
    },
    /** The chosen equipment's handle in the model, to highlight. */
    handle: () => modelHandle(item),
    /** The model was read again: nozzle states and handles may have changed. */
    modelChanged: () => { if (!dirty()) renderProps(); },
    /** Clicking equipment in the 3D view offers its properties. */
    pickButtons(meta, btns) {
      if (!meta?.handle || !btns) return;
      const other = items.find((it) => modelHandle(it) === meta.handle);
      if (!other || other === item) return;
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: `Properties of ${label(other)}` });
      b.onclick = () => select(other);
      btns.append(b);
    },
  };
}
