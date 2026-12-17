// P&ID from a PDF: choose a PDF, have Claude read the sheet, review what it found, then draw it in the
// P&ID drawing open in Plant 3D with Plant's own symbols and lines (connections, nozzles, flow arrows).
//
//   createPdfImport({ button, dialog, tool, context })
//   context() -> { snap, editable, unitsPerInch, step, reload }   (see pid.js)
//
// The PDF goes to POST /api/pid/extract (server.js), which asks Claude and returns a checked model
// (pdfpid.js). Nothing is drawn until the user presses Draw; each symbol and line is then a call to
// p3d_pid_place_asset / p3d_pid_draw_line, and everything drawn can be erased again from this dialog.
import { layoutPid } from "./pdfpid-layout.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const MAX_PDF = 24e6;
const CATEGORY_NAMES = {
  Equipment: "Equipment", PipeLines: "Process lines", InLineAssets: "Valves and inline", Instrumentation: "Instruments",
  Nozzles: "Nozzles", SignalLines: "Signal lines", NonEngineeringItems: "Other items", Other: "Other",
};

export function createPdfImport({ button, dialog, tool, context }) {
  let available = false;     // an API key is set and this is the local page
  let enabled = false;       // the drawing is open in Plant 3D
  let state = null;          // { model, styles, units, include, opts }
  let drawn = [];            // { id, handle } of what this dialog drew
  let working = false;       // drawing: the dialog cannot be closed
  let abort = null;

  button.hidden = true;
  button.onclick = () => { reset(); showChoose(); dialog.showModal(); };
  dialog.addEventListener("cancel", (e) => { if (working) e.preventDefault(); });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;          // closed and opened again before this event arrived
    abort?.abort();
    if (drawn.length) context().reload();
  });

  const body = () => dialog.querySelector(".pdf-body");
  const shell = (title, html) => {
    dialog.innerHTML = `<form method="dialog" class="pdf-form"><h2>${esc(title)}</h2><div class="pdf-body">${html}</div></form>`;
    return body();
  };
  const close = () => dialog.close();

  function reset() { state = null; drawn = []; working = false; }

  function update() {
    button.hidden = !available;
    button.disabled = !enabled;
    button.title = enabled
      ? "Draw a P&ID from a PDF: Claude reads the sheet, you check it, then it is drawn in the open drawing"
      : "Open a P&ID drawing in Plant 3D and press Refresh to import a PDF into it";
  }

  // ------------------------------------------------------------ 1. choose the PDF
  function showChoose(error = "") {
    const ctx = context();
    const b = shell("Draw a P&ID from a PDF", `
      <p>Claude reads the P&amp;ID on the page you choose and lists its equipment, valves, instruments and lines.
      You check the list before anything is drawn in <strong>${esc(ctx.snap?.drawing || "the drawing")}</strong>.</p>
      <p class="meta">The PDF is sent to the Anthropic API to be read. Symbols and lines are drawn with this project's own P&amp;ID styles.</p>
      <label class="field">PDF file<input type="file" id="pdfFile" accept="application/pdf,.pdf"></label>
      <label class="field pdf-narrow">Page<input type="number" id="pdfPage" value="1" min="1" step="1"></label>
      <p class="pdf-error" id="pdfError" role="alert">${esc(error)}</p>
      <div class="btns"><button type="button" id="pdfCancel">Cancel</button><button type="button" class="allow" id="pdfRead">Read the PDF</button></div>`);
    b.querySelector("#pdfCancel").onclick = close;
    b.querySelector("#pdfRead").onclick = () => readPdf(b);
  }

  async function readPdf(b) {
    const file = b.querySelector("#pdfFile").files[0];
    const fail = (t) => { b.querySelector("#pdfError").textContent = t; };
    if (!file) return fail("Choose a PDF file first.");
    if (file.size > MAX_PDF) return fail(`That file is ${(file.size / 1e6).toFixed(1)} MB; the limit is ${MAX_PDF / 1e6} MB. Save the sheet as a smaller PDF.`);
    const page = Math.max(1, Math.floor(Number(b.querySelector("#pdfPage").value) || 1));
    const ctx = context();

    const started = Date.now();
    const bar = shell("Reading the PDF", `
      <p id="pdfWait">Sending ${esc(file.name)} to Claude…</p>
      <p class="meta">A busy sheet can take a couple of minutes. Nothing is drawn yet.</p>
      <div class="btns"><button type="button" id="pdfStop">Stop</button></div>`);
    abort = new AbortController();
    const timer = setInterval(() => {
      const s = Math.round((Date.now() - started) / 1000);
      const el = bar.querySelector("#pdfWait");
      if (el) el.textContent = `Claude is reading page ${page} of ${file.name}… ${s} s`;
    }, 1000);
    bar.querySelector("#pdfStop").onclick = () => abort.abort();
    try {
      const pdf = toBase64(new Uint8Array(await file.arrayBuffer()));
      const r = await fetch("/api/pid/extract", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pdf, page, drawing: ctx.snap?.path }),
        signal: abort.signal,
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error || "Could not read the PDF.");
      startReview(r);
    } catch (e) {
      if (abort.signal.aborted) showChoose();
      else showChoose(String(e?.message ?? e));
    } finally {
      clearInterval(timer);
    }
  }

  // ------------------------------------------------------------ 2. review
  function startReview(r) {
    const ctx = context();
    const inch = ctx.unitsPerInch || 1;
    const boxes = (ctx.snap?.objects || []).map((o) => o.box).filter((b) => Array.isArray(b) && b.length === 4);
    // Beside what is already drawn, so nothing lands on top of it.
    const origin = boxes.length
      ? [Math.max(...boxes.map((b) => b[2])) + 2 * inch, Math.min(...boxes.map((b) => b[1]))]
      : [1 * inch, 1 * inch];
    state = {
      model: r.model,
      styles: r.styles,
      units: r.units,
      include: { items: new Set(r.model.items.map((i) => i.id)), lines: new Set(r.model.lines.map((l) => l.id)) },
      opts: { width: 30 * inch, ox: origin[0], oy: origin[1] },
      inch,
    };
    renderReview();
  }

  const styleOptions = (kind, selected) => {
    const list = state.styles.filter((s) => s.kind === kind);
    const groups = new Map();
    for (const s of list) {
      const k = s.category || "Other";
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(s);
    }
    return `<option value="">(choose)</option>` + [...groups].map(([k, v]) =>
      `<optgroup label="${esc(CATEGORY_NAMES[k] || k)}">${v.map((s) =>
        `<option value="${esc(s.name)}"${s.name === selected ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</optgroup>`).join("");
  };

  /** The model without what the user switched off; connections to removed things become free ends. */
  function effective() {
    const { model, include } = state;
    const items = model.items.filter((i) => include.items.has(i.id));
    const keepItem = new Set(items.map((i) => i.id));
    const lines = model.lines.filter((l) => include.lines.has(l.id));
    const keepLine = new Set(lines.map((l) => l.id));
    const ok = (ref) => (keepItem.has(ref) || keepLine.has(ref) ? ref : "");
    return {
      ...model,
      items,
      lines: lines.map((l) => ({ ...l, from: ok(l.from), to: ok(l.to), inline: l.inline.filter((id) => keepItem.has(id)) })),
    };
  }

  function problems() {
    const m = effective();
    const bad = [];
    for (const i of m.items) if (!i.styleName) bad.push(`${i.id} has no symbol style`);
    for (const l of m.lines) if (!l.styleName) bad.push(`${l.id} has no line style`);
    return bad;
  }

  function renderReview() {
    const { model, opts, inch } = state;
    const u = state.units;
    const b = shell(`Check what was read${model.sheet.title ? ` · ${model.sheet.title}` : ""}`, `
      ${[...(model.notes || []), ...(model.warnings || [])].length ? `<details class="pdf-notes" open><summary>${(model.notes || []).length + (model.warnings || []).length} things to look at</summary><ul>${
        [...(model.warnings || []).map((t) => `<li class="warn">${esc(t)}</li>`), ...(model.notes || []).map((t) => `<li>${esc(t)}</li>`)].join("")}</ul></details>` : ""}
      <div class="pdf-grid">
        <div class="pdf-tables">
          <h3>Symbols <span class="meta" id="pdfItemCount"></span></h3>
          <div class="pdf-scroll"><table class="pdf-table" id="pdfItems"><thead><tr><th></th><th>Id</th><th>Tag</th><th>What</th><th>Symbol style</th><th title="Degrees">Rot.</th></tr></thead><tbody>${
            model.items.map((i) => `<tr data-id="${esc(i.id)}" class="${i.confidence === "low" ? "low" : ""}" title="${esc(i.note)}">
              <td><input type="checkbox" data-f="inc" checked aria-label="Draw ${esc(i.id)}"></td>
              <td>${esc(i.id)}</td>
              <td><input data-f="tag" value="${esc(i.tag)}" size="9"></td>
              <td>${esc(i.description)}${i.note ? ` <span class="chip missing">${esc(i.note)}</span>` : ""}</td>
              <td><select data-f="style">${styleOptions("asset", i.styleName)}</select></td>
              <td><select data-f="rot">${[0, 90, 180, 270].map((d) => `<option${d === i.rotationDeg ? " selected" : ""}>${d}</option>`).join("")}</select></td></tr>`).join("")}</tbody></table></div>
          <h3>Lines <span class="meta" id="pdfLineCount"></span></h3>
          <div class="pdf-scroll"><table class="pdf-table" id="pdfLines"><thead><tr><th></th><th>Id</th><th>Line no. / tag</th><th>Line style</th><th>From → to</th><th>On it</th></tr></thead><tbody>${
            model.lines.map((l) => `<tr data-id="${esc(l.id)}" class="${l.confidence === "low" ? "low" : ""}" title="${esc(l.note)}">
              <td><input type="checkbox" data-f="inc" checked aria-label="Draw ${esc(l.id)}"></td>
              <td>${esc(l.id)}</td>
              <td><input data-f="tag" value="${esc(l.lineNumber)}" size="14"></td>
              <td><select data-f="style">${styleOptions("line", l.styleName)}</select></td>
              <td>${esc(l.from || "free")} → ${esc(l.to || "free")}${l.note ? ` <span class="chip missing">${esc(l.note)}</span>` : ""}</td>
              <td>${esc(l.inline.join(", "))}</td></tr>`).join("")}</tbody></table></div>
        </div>
        <div class="pdf-side">
          <h3>Where it goes</h3>
          <div class="pdf-opts">
            <label>Width <input type="number" id="pdfWidth" value="${round(opts.width / inch)}" min="1" step="1"> in</label>
            <label>Left edge X <input type="number" id="pdfX" value="${round(opts.ox / inch)}" step="1"> in</label>
            <label>Bottom edge Y <input type="number" id="pdfY" value="${round(opts.oy / inch)}" step="1"> in</label>
          </div>
          <p class="meta">Drawing units: ${esc(u)}. Positions snap to the page's grid step. Circles are symbols, diamonds sit on a line.</p>
          <div class="pdf-preview" id="pdfPreview" role="img" aria-label="Preview of the layout"></div>
        </div>
      </div>
      <p class="pdf-error" id="pdfError" role="alert"></p>
      <div class="btns"><button type="button" id="pdfBack">Another PDF</button><button type="button" id="pdfCancel">Cancel</button><button type="button" class="allow" id="pdfDraw">Draw</button></div>`);

    const refresh = () => {
      for (const tr of b.querySelectorAll("#pdfItems tbody tr")) {
        const i = state.model.items.find((x) => x.id === tr.dataset.id);
        tr.classList.toggle("off", !state.include.items.has(i.id));
        tr.querySelector('[data-f="style"]').classList.toggle("invalid", state.include.items.has(i.id) && !i.styleName);
      }
      for (const tr of b.querySelectorAll("#pdfLines tbody tr")) {
        const l = state.model.lines.find((x) => x.id === tr.dataset.id);
        tr.classList.toggle("off", !state.include.lines.has(l.id));
        tr.querySelector('[data-f="style"]').classList.toggle("invalid", state.include.lines.has(l.id) && !l.styleName);
      }
      b.querySelector("#pdfItemCount").textContent = `${state.include.items.size} of ${model.items.length}`;
      b.querySelector("#pdfLineCount").textContent = `${state.include.lines.size} of ${model.lines.length}`;
      const bad = problems();
      const btn = b.querySelector("#pdfDraw");
      btn.disabled = !!bad.length || (!state.include.items.size && !state.include.lines.size);
      btn.textContent = `Draw ${state.include.items.size} symbols and ${state.include.lines.size} lines`;
      b.querySelector("#pdfError").textContent = bad.length ? `Choose a style first: ${bad.slice(0, 6).join(", ")}${bad.length > 6 ? "…" : ""}.` : "";
      b.querySelector("#pdfPreview").innerHTML = previewSvg(layout());
    };

    const cell = (tr) => {
      const id = tr.dataset.id;
      const isLine = tr.closest("#pdfLines");
      return isLine ? [state.model.lines.find((x) => x.id === id), "lines"] : [state.model.items.find((x) => x.id === id), "items"];
    };
    b.querySelector(".pdf-tables").addEventListener("input", (e) => {
      const tr = e.target.closest("tr");
      if (!tr) return;
      const [rec, set] = cell(tr);
      const f = e.target.dataset.f;
      if (f === "inc") state.include[set][e.target.checked ? "add" : "delete"](rec.id);
      else if (f === "tag") rec[set === "lines" ? "lineNumber" : "tag"] = e.target.value;
      else if (f === "style") rec.styleName = e.target.value;
      else if (f === "rot") rec.rotationDeg = Number(e.target.value);
      refresh();
    });
    for (const [id, key, mul] of [["#pdfWidth", "width", inch], ["#pdfX", "ox", inch], ["#pdfY", "oy", inch]])
      b.querySelector(id).oninput = (e) => { const v = Number(e.target.value); if (Number.isFinite(v) && (key !== "width" || v > 0)) { opts[key] = v * mul; refresh(); } };
    b.querySelector("#pdfBack").onclick = () => showChoose();
    b.querySelector("#pdfCancel").onclick = close;
    b.querySelector("#pdfDraw").onclick = draw;
    refresh();
  }

  const round = (v) => Math.round(v * 100) / 100;
  const layout = () => layoutPid(effective(), { origin: [state.opts.ox, state.opts.oy], width: state.opts.width, step: context().step || 0 });

  function previewSvg(L) {
    const [w, h] = L.size;
    const pad = w * 0.02;
    const X = (x) => (x - L.origin[0] + pad).toFixed(3);
    const Y = (y) => (L.origin[1] + h - y + pad).toFixed(3);
    const r = w / 90;
    const m = effective();
    const tag = (id) => m.items.find((i) => i.id === id)?.tag || id;
    const lines = L.lines.map((l) => `<polyline points="${l.points.map(([x, y]) => `${X(x)},${Y(y)}`).join(" ")}" fill="none" stroke="currentColor" stroke-width="${(r / 3).toFixed(3)}"/>`).join("");
    const syms = L.symbols.map((s) => s.inline
      ? `<rect x="${(+X(s.x) - r * 0.7).toFixed(3)}" y="${(+Y(s.y) - r * 0.7).toFixed(3)}" width="${(r * 1.4).toFixed(3)}" height="${(r * 1.4).toFixed(3)}" transform="rotate(45 ${X(s.x)} ${Y(s.y)})" class="pv-inline"/>`
      : `<circle cx="${X(s.x)}" cy="${Y(s.y)}" r="${r.toFixed(3)}" class="pv-sym"/>`).join("");
    const labels = L.symbols.map((s) => `<text x="${X(s.x)}" y="${(+Y(s.y) - r * 1.4).toFixed(3)}" font-size="${(r * 1.5).toFixed(3)}" text-anchor="middle">${esc(tag(s.id))}</text>`).join("");
    return `<svg viewBox="0 0 ${(w + 2 * pad).toFixed(3)} ${(h + 2 * pad).toFixed(3)}" preserveAspectRatio="xMidYMid meet"><rect x="${pad}" y="${pad}" width="${w}" height="${h}" class="pv-sheet"/>${lines}${syms}${labels}</svg>`;
  }

  // ------------------------------------------------------------ 3. draw
  async function draw() {
    const ctx = context();
    if (!ctx.editable()) return showChoose("The drawing is not open in Plant 3D any more. Open it and press Refresh.");
    const L = layout();
    const m = effective();
    if (!window.confirm(`Draw ${m.items.length} symbols and ${m.lines.length} lines in ${ctx.snap.drawing}?\n\nThey are drawn in Plant 3D with its own P&ID commands. This dialog can erase them again afterwards, and so can Plant 3D's UNDO.`)) return;

    const byId = new Map(m.items.map((i) => [i.id, i]));
    const lineById = new Map(m.lines.map((l) => [l.id, l]));
    const symById = new Map(L.symbols.map((s) => [s.id, s]));
    const lineGeom = new Map(L.lines.map((l) => [l.id, l]));
    const total = L.order.length;
    const b = shell("Drawing in Plant 3D", `<p id="pdfProg">Starting…</p><ol class="pdf-log" id="pdfLog"></ol><div class="btns" id="pdfEnd"></div>`);
    const log = b.querySelector("#pdfLog");
    const add = (text, bad) => log.insertAdjacentHTML("beforeend", `<li class="${bad ? "bad" : ""}">${esc(text)}</li>`);
    working = true;
    drawn = [];
    const failed = [];
    let n = 0;
    for (const step of L.order) {
      b.querySelector("#pdfProg").textContent = `Drawing ${++n} of ${total}…`;
      try {
        let r;
        if (step.type === "symbol") {
          const it = byId.get(step.id), s = symById.get(step.id);
          r = await tool("p3d_pid_place_asset", {
            styleName: it.styleName, position: [s.x, s.y, 0], rotationDeg: s.rotationDeg,
            ...(it.tag ? { tag: it.tag } : {}), drawing: ctx.snap.path,
          }, true);
          add(`${it.tag || it.description || it.id}: ${it.styleName}`);
        } else {
          const ln = lineById.get(step.id), g = lineGeom.get(step.id);
          r = await tool("p3d_pid_draw_line", {
            styleName: ln.styleName, vertices: g.points.map(([x, y]) => [x, y, 0]),
            ...(ln.lineNumber ? { tag: ln.lineNumber } : {}), drawing: ctx.snap.path,
          }, true);
          add(`${ln.lineNumber || ln.id}: ${ln.styleName}, ${g.points.length} points`);
        }
        if (r?.handle) drawn.push({ id: step.id, handle: r.handle });
        for (const w of [...(r?.warnings || []), ...(r?.warning ? [r.warning] : [])]) add(`  ${w}`, true);
      } catch (e) {
        failed.push(step.id);
        add(`${step.id} failed: ${e?.message ?? e}`, true);
      }
    }
    working = false;
    b.querySelector("#pdfProg").textContent = failed.length
      ? `Done: ${drawn.length} drawn, ${failed.length} failed (${failed.join(", ")}).`
      : `Done: ${drawn.length} objects drawn.`;
    const end = b.querySelector("#pdfEnd");
    end.innerHTML = `<button type="button" id="pdfErase"${drawn.length ? "" : " disabled"}>Erase what was drawn</button><button type="button" class="allow" id="pdfClose">Close</button>`;
    end.querySelector("#pdfClose").onclick = close;
    end.querySelector("#pdfErase").onclick = async (ev) => {
      if (!drawn.length || !window.confirm(`Erase the ${drawn.length} objects drawn from the PDF?`)) return;
      ev.target.disabled = true;
      try {
        await tool("p3d_pid_erase", { handles: drawn.map((d) => d.handle), drawing: ctx.snap.path }, true);
        add(`Erased ${drawn.length} objects.`);
        b.querySelector("#pdfProg").textContent = "Erased.";
        drawn = [];
        ctx.reload();
      } catch (e) {
        add(`Could not erase: ${e?.message ?? e}`, true);
        ev.target.disabled = false;
      }
    };
  }

  return {
    setAvailable(v) { available = !!v; update(); },
    setEnabled(v) { enabled = !!v; update(); },
  };
}

function toBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
