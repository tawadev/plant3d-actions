// One scene from every 3D model drawing of the project (p3d_model_snapshot, one per drawing).
// Handles repeat between drawings, so each becomes "Drawing.dwg|handle" here, except in the drawing
// named by `bare` (the one open in Plant 3D), whose handles stay as Plant 3D knows them so that
// zoom, routing and edits can use them directly.

const rounded = (p) => p.map((v) => Math.round(v * 10) / 10).join(",");
const rowKey = (drawing, rowId) => `${String(drawing).toLowerCase()}|${rowId}`;

/** Combines snapshots into what buildModelScene takes, plus find(drawing, rowId) -> handle. */
export function mergeModels(snapshots, { bare = "" } = {}) {
  const parts = [], points = [], boxes = [], byRow = new Map(), seen = new Set();
  for (const s of snapshots) {
    const own = (h) => (bare && String(s.drawing).toLowerCase() === bare.toLowerCase() ? String(h) : `${s.drawing}|${h}`);
    const tag = (x) => ({ ...x, handle: own(x.handle), drawing: s.drawing });
    for (const p of s.parts?.parts || []) {
      parts.push(tag(p));
      if (p.rowId) byRow.set(rowKey(s.drawing, p.rowId), own(p.handle));
    }
    for (const p of s.points?.items || []) points.push(tag(p));
    boxes.push(...(s.extents?.items || []).map(tag));
  }
  // A drawing that is xrefed by another arrives twice: once itself and once inside the other
  // ("xref/entity"). Keep its own copy.
  const inXref = (it) => it.handle.includes("/");
  const items = [];
  for (const it of [...boxes.filter((b) => !inXref(b)), ...boxes.filter(inXref)]) {
    const key = `${it.type}|${rounded(it.min)}|${rounded(it.max)}`;
    if (inXref(it) && seen.has(key)) continue;
    seen.add(key);
    items.push(it);
  }
  const extents = { items };
  if (items.length) {
    extents.overallMin = [0, 1, 2].map((i) => items.reduce((m, it) => Math.min(m, it.min[i]), Infinity));
    extents.overallMax = [0, 1, 2].map((i) => items.reduce((m, it) => Math.max(m, it.max[i]), -Infinity));
  }
  return {
    parts: { parts },
    points: { items: points },
    extents,
    units: snapshots.find((s) => s.units)?.units || "in",
    find: (drawing, rowId) => byRow.get(rowKey(drawing, rowId)) || null,
  };
}

/**
 * Reads every model drawing of the project, one at a time. A drawing that cannot be read is
 * reported in `failed` and the others are still shown.
 */
export async function loadProjectModel(tool, onProgress, { forRouting = false } = {}) {
  const info = await tool("p3d_project_info");
  // For routing: the open drawing keeps its own handles, and its routing boxes come along.
  const active = forRouting ? await tool("p3d_status").catch(() => null) : null;
  const bare = active?.activeDrawing ? active.activeDrawing.split(/[\\/]/).pop() : "";
  const piping = (info.parts || []).find((p) => p.part === "Piping");
  const drawings = (piping?.drawings || []).filter((d) => /\.dwg$/i.test(d));
  const snapshots = [], failed = [];
  for (const [i, path] of drawings.entries()) {
    const name = path.split(/[\\/]/).pop();
    onProgress?.(`Reading model ${i + 1} of ${drawings.length}: ${name}…`);
    try { snapshots.push(await tool("p3d_model_snapshot", { drawing: path, includeMeshes: true })); }
    catch (e) { failed.push({ drawing: name, error: e?.message ?? String(e) }); }
  }
  if (!snapshots.length)
    throw new Error(failed[0] ? `${failed[0].drawing}: ${failed[0].error}` : "The project has no 3D model drawings.");
  const merged = mergeModels(snapshots, { bare });
  if (forRouting) {
    // Routing boxes (drawn on the zone layers, or listed in routing-rules.json) belong to the open drawing.
    const open = await tool("p3d_model_extents", { limit: 1 }).catch(() => null);
    for (const k of ["zones", "rulesError", "zoneWarning", "rulesFile"]) if (open?.[k] != null) merged.extents[k] = open[k];
  }
  return {
    ...merged,
    drawings: snapshots.map((s) => ({ drawing: s.drawing, source: s.source, truncated: s.truncated })),
    failed,
  };
}
