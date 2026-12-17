// The P&ID tool palette, as Plant 3D's TOOLPALETTES window shows it: vertical tabs (Lines, Equipment,
// Valves ...), each with its headings, separators and tool pictures. Read from the plugin
// (p3d_pid_tool_palette); clicking a tool picks its style to draw with.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * The tools matching `text` (in the tool name, style name or heading), across all palettes:
 * [{ palette, heading, tool }]. Empty text: none.
 */
export function findTools(palettes, text) {
  const words = String(text || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const found = [];
  for (const p of palettes || []) {
    let heading = "";
    for (const item of p.items || []) {
      if (item.heading) { heading = item.heading; continue; }
      if (!item.style) continue;
      const hay = `${item.name} ${item.style} ${heading} ${p.name}`.toLowerCase();
      if (words.every((w) => hay.includes(w))) found.push({ palette: p.name, heading, tool: item });
    }
  }
  return found;
}

/**
 * createToolPalette(el, hooks): hooks.read(group) -> p3d_pid_tool_palette result; hooks.onPick(tool,
 * paletteName) when a tool is clicked; hooks.remember / recall(key) keep the open tab and group.
 * Returns { load(), setActive(style), setEnabled(on, why) }.
 */
export function createToolPalette(el, hooks) {
  let data = null;       // the tool palette result
  let tab = 0;           // the open palette
  let activeStyle = null;
  let enabled = false, why = "";
  let loading = null;

  el.innerHTML = `
    <div class="tp-head">
      <select class="tp-group" aria-label="Palette group"></select>
      <button type="button" class="tp-hide" title="Hide the tool palette">«</button>
    </div>
    <input type="search" class="tp-find" placeholder="Find a tool" aria-label="Find a tool">
    <div class="tp-body">
      <div class="tp-tabs" role="tablist" aria-orientation="vertical"></div>
      <div class="tp-tools" role="tabpanel"><p class="tp-note">Reading Plant 3D's tool palette…</p></div>
    </div>
    <button type="button" class="tp-show" title="Show the tool palette">Tool palette</button>`;
  const q = (s) => el.querySelector(s);
  const groupSel = q(".tp-group"), find = q(".tp-find"), tabs = q(".tp-tabs"), tools = q(".tp-tools");

  const collapse = (on) => { el.classList.toggle("collapsed", on); hooks.remember?.("palette.hidden", on ? "1" : ""); };
  q(".tp-hide").onclick = () => collapse(true);
  q(".tp-show").onclick = () => collapse(false);
  if (hooks.recall?.("palette.hidden")) el.classList.add("collapsed");

  groupSel.onchange = () => { hooks.remember?.("palette.group", groupSel.value); load(groupSel.value); };
  find.oninput = () => render();
  find.onkeydown = (e) => { if (e.key === "Escape") { find.value = ""; render(); } };

  function button(tool, paletteName, title) {
    const pressed = activeStyle && tool.style === activeStyle;
    const pic = tool.image ? `<img src="${tool.image}" alt="" width="32" height="32" draggable="false">`
                           : `<span class="tp-noimg">${esc(tool.name.slice(0, 3))}</span>`;
    return `<button type="button" class="tp-tool" data-style="${esc(tool.style)}" data-palette="${esc(paletteName)}"
      aria-pressed="${pressed}" title="${esc(title || tool.name)}${enabled ? "" : ` — ${esc(why)}`}" aria-label="${esc(tool.name)}"
      ${enabled ? "" : "disabled"}>${pic}</button>`;
  }

  function render() {
    if (!data) return;
    const palettes = data.palettes || [];
    tab = Math.min(tab, Math.max(0, palettes.length - 1));
    const text = find.value.trim();
    tabs.innerHTML = palettes.map((p, i) =>
      `<button type="button" role="tab" aria-selected="${!text && i === tab}" data-tab="${i}" title="${esc(p.name)}"><span>${esc(p.name)}</span></button>`).join("");
    if (text) {
      const found = findTools(palettes, text);
      tools.innerHTML = found.length
        ? `<div class="tp-grid">${found.map((f) => button(f.tool, f.palette, `${f.tool.name} (${f.palette}${f.heading ? ` · ${f.heading}` : ""})`)).join("")}</div>`
        : `<p class="tp-note">No tool matches “${esc(text)}”.</p>`;
    } else {
      const p = palettes[tab];
      let html = "", grid = [];
      const flush = () => { if (grid.length) html += `<div class="tp-grid">${grid.join("")}</div>`; grid = []; };
      for (const item of p?.items || []) {
        if (item.heading) { flush(); html += `<div class="tp-heading">${esc(item.heading)}</div>`; }
        else if (item.separator) { flush(); html += `<hr class="tp-sep">`; }
        else if (item.style) grid.push(button(item, p.name));
      }
      flush();
      tools.innerHTML = html || `<p class="tp-note">This palette has no P&amp;ID tools.</p>`;
    }
    for (const b of tabs.querySelectorAll("[data-tab]"))
      b.onclick = () => { tab = Number(b.dataset.tab); hooks.remember?.("palette.tab", palettes[tab]?.name || ""); find.value = ""; render(); };
    for (const b of tools.querySelectorAll(".tp-tool"))
      b.onclick = () => {
        const p = palettes.find((x) => x.name === b.dataset.palette);
        const t = p?.items.find((x) => x.style === b.dataset.style);
        if (t) hooks.onPick?.(t, p.name);
      };
  }

  async function load(group) {
    if (loading) return loading;
    if (!data) tools.innerHTML = `<p class="tp-note">Reading Plant 3D's tool palette…</p>`;
    loading = (async () => {
      try {
        data = await hooks.read(group || hooks.recall?.("palette.group") || undefined);
      } catch (e) {
        data = null;
        tabs.innerHTML = "";
        tools.innerHTML = `<p class="tp-note err">Could not read the tool palette: ${esc(e?.message ?? e)}</p>`;
        return;
      } finally { loading = null; }
      groupSel.innerHTML = (data.groups || [data.group]).map((g) => `<option${g === data.group ? " selected" : ""}>${esc(g)}</option>`).join("");
      groupSel.title = data.standard ? `The project's symbol standard is ${data.standard}` : "Palette group";
      const want = hooks.recall?.("palette.tab");
      const i = (data.palettes || []).findIndex((p) => p.name === want);
      tab = i >= 0 ? i : 0;
      render();
    })();
    return loading;
  }

  return {
    load,
    loaded: () => !!data,
    setActive(style) { if (style === activeStyle) return; activeStyle = style || null; render(); },
    setEnabled(on, reason = "") { if (on === enabled && reason === why) return; enabled = on; why = reason; render(); },
  };
}
