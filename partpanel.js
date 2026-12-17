// The properties of one part in a page's Properties pane, the project's own ones editable. Only
// properties change, never geometry.
// - domain "Piping" (Modeling page): a pipe, elbow, flange, valve, gasket or weld, in the same pane as
//   equipment. What comes from the spec catalog, the geometry or the line is read only.
// - domain "PnId" (P&ID page): any P&ID object (line, valve, instrument, equipment ...).
import { fieldLabel } from "./equipmentform.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * el:    { props, propsMeta, propsPane }
 * hooks: tool(name, args, write), onFocus(handle | null) when a part is shown or let go,
 *        onSaved() after a save, refreshLive()
 * opts:  { domain: "Piping" | "PnId" }
 */
export function createPartPanel(el, hooks, { domain = "Piping" } = {}) {
  const pid = domain === "PnId";
  let part = null;           // { handle, rowId, drawing, type } as the model gives it
  let record = null;         // p3d_part_properties result
  let edits = {};
  let notice = null;
  let busy = false;

  const valuesOf = () => Object.fromEntries((record?.fields || []).map((f) => [f.name, f.value]));
  const changes = () => {
    const old = valuesOf();
    return Object.fromEntries(Object.entries(edits).map(([k, v]) => [k, v.trim()]).filter(([k, v]) => (old[k] ?? "") !== v));
  };
  const dirty = () => Object.keys(changes()).length > 0;
  const discardOk = () => !dirty() || window.confirm("Discard the changes you have not saved?");
  const inOpenDrawing = () => part && !String(part.handle).includes("|");
  const title = () => record ? (record.tag && !record.tag.includes("?") ? record.tag : record.className || part?.type || "Part") : (part?.type || "Part");

  function input(f, value) {
    return `<label class="field">${esc(fieldLabel(f.name))}<input type="text" data-name="${esc(f.name)}" value="${esc(value)}"${
      f.kind === "number" || f.kind === "integer" ? ' inputmode="decimal"' : ""} autocomplete="off"></label>`;
  }

  function render() {
    if (!part) return;
    const pane = el.props;
    el.propsMeta.textContent = [title(), record?.className, record?.drawing || part.drawing].filter(Boolean).join(" · ");
    if (!record) {
      pane.innerHTML = notice?.error
        ? `<div class="eq-notice err" role="status">${esc(notice.text)}</div>`
        : `<p class="meta">Reading the part's properties…</p>`;
      return;
    }
    const values = { ...valuesOf(), ...edits };
    const editable = record.fields.filter((f) => f.editable);
    const filled = editable.filter((f) => f.value !== "" || f.name in edits);
    const empty = editable.filter((f) => !filled.includes(f));
    const fixed = record.fields.filter((f) => !f.editable);
    const summary = [["Description", record.description], ["Size", record.size], ["Spec", record.spec], ["Line", record.lineNumber]].filter(([, v]) => v);

    pane.innerHTML = `
      <div class="eq-props-top">
        <p class="meta">${pid ? "P&amp;ID object" : "3D model part"}${inOpenDrawing() ? "" : `, in ${esc(record.drawing || part.drawing || "another drawing")}`}.</p>
        ${inOpenDrawing() ? `<button type="button" class="pt-zoom">Zoom in Plant 3D</button>` : ""}
      </div>
      ${notice ? `<div class="eq-notice${notice.error ? " err" : ""}" role="status">${esc(notice.text)}${(notice.warnings || []).map((w) => `<br>${esc(w)}`).join("")}</div>` : ""}
      ${summary.length ? `<dl class="eq-fixed pt-summary">${summary.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : ""}
      <form class="eq-form">
        <h2>Properties</h2>
        ${filled.map((f) => input(f, values[f.name])).join("") || (empty.length ? "" : `<p class="meta">Nothing here can be edited.</p>`)}
        ${empty.length ? `<details${filled.length ? "" : " open"}><summary>Empty properties (${empty.length})</summary><div class="eq-more">${empty.map((f) => input(f, values[f.name])).join("")}</div></details>` : ""}
        ${fixed.length ? `<details${pid ? "" : " open"}><summary>${pid ? "Set by Plant 3D (read only)" : "From the spec, the geometry or the line (read only)"}</summary><dl class="eq-fixed">${fixed.map((f) => `<dt>${esc(fieldLabel(f.name))}</dt><dd>${esc(f.value)}</dd>`).join("")}</dl></details>` : ""}
        <div class="eq-actions">
          <button type="submit" class="run eq-save">Save to project</button>
          <button type="button" class="eq-discard">Discard</button>
        </div>
      </form>`;

    for (const x of pane.querySelectorAll("input[data-name]")) x.oninput = () => { edits[x.dataset.name] = x.value; updateButtons(); };
    const zoom = pane.querySelector(".pt-zoom");
    if (zoom) zoom.onclick = () => hooks.tool("p3d_zoom", { handles: [part.handle] })
      .catch((e) => { notice = { text: `Zoom failed: ${e?.message ?? e}`, error: true }; render(); });
    pane.querySelector(".eq-discard").onclick = () => { edits = {}; notice = null; render(); };
    pane.querySelector(".eq-form").onsubmit = (e) => { e.preventDefault(); save(); };
    updateButtons();
  }

  function updateButtons() {
    const old = valuesOf();
    for (const x of el.props.querySelectorAll("input[data-name]"))
      x.classList.toggle("changed", x.value.trim() !== (old[x.dataset.name] ?? ""));
    const changed = dirty();
    const save = el.props.querySelector(".eq-save"), discard = el.props.querySelector(".eq-discard");
    if (save) save.disabled = busy || !changed;
    if (discard) discard.disabled = busy || !changed;
  }

  const where = () => ({ domain, ...(part.rowId ? { rowId: Number(part.rowId) } : { handle: String(part.handle) }) });

  async function load() {
    record = null;
    render();
    try {
      record = await hooks.tool("p3d_part_properties", where());
    } catch (e) {
      const old = /Unknown method/i.test(String(e?.message ?? e));
      notice = { text: old ? "This Plant 3D plugin is older than this page. Rebuild and reload Plant3DMcpBridge to see part properties."
        : `Could not read the properties: ${e?.message ?? e}`, error: true };
    }
    render();
  }

  async function save() {
    if (busy) return;
    const props = changes();
    const names = Object.keys(props);
    if (!names.length) return;
    const old = valuesOf();
    const lines = names.map((n) => `${fieldLabel(n)}: ${old[n] || "(empty)"} → ${props[n] || "(empty)"}`);
    if (!window.confirm(`Change ${title()} in the ${pid ? "P&ID" : "3D model"} database?\n\n${lines.join("\n")}`)) return;
    busy = true;
    updateButtons();
    try {
      const result = await hooks.tool("p3d_set_part_properties", { ...where(), properties: props }, true);
      edits = {};
      const n = result.updated?.length ?? 0;
      notice = { text: `Saved ${n} ${n === 1 ? "value" : "values"}.`, warnings: result.warnings };
      busy = false;
      await load();
      hooks.onSaved();
    } catch (e) {
      notice = { text: `Not saved. ${e?.message ?? e}`, error: true };
      render();
    } finally {
      busy = false;
      updateButtons();
      hooks.refreshLive?.();
    }
  }

  window.addEventListener("beforeunload", (e) => { if (dirty()) e.preventDefault(); });

  return {
    /** Shows a part from the model ({ handle, rowId, drawing, type }). False if the user kept unsaved edits. */
    show(next) {
      if (busy || !next) return false;
      if (part && part.handle === next.handle) { el.propsPane.open = true; return true; }
      if (!discardOk()) return false;
      part = next;
      edits = {};
      notice = null;
      el.propsPane.open = true;
      load();
      hooks.onFocus(part.handle);
      return true;
    },
    /** Lets go of the part, e.g. when equipment is chosen. False if the user kept unsaved edits. */
    clear() {
      if (!part) return true;
      if (!discardOk()) return false;
      part = null; record = null; edits = {}; notice = null;
      return true;
    },
    handle: () => part?.handle || null,
    active: () => !!part,
  };
}
