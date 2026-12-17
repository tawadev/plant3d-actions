// The P&ID page's drawing view: a p3d_pid_snapshot drawn on a canvas, with a reference grid, pan
// (drag), zoom (wheel, about the pointer), pick (click), and three modes:
//   select  click chooses an object; dragging an object moves it (by whole grid steps when snapping);
//           a chosen line shows grips, three on each segment: dragging an end grip stretches the line
//           there, dragging the middle grip moves that segment and stretches its neighbours
//   line    click to add vertices, double-click or Enter to finish, Backspace undoes a vertex, Esc cancels
//   symbol  click to place; R turns the symbol 90 degrees; on a line it follows the line
// Strokes, fills and texts carry the index of the P&ID object they belong to (or -1), so a click finds
// the object and highlighting or dragging it is redrawing its own pieces. The view only proposes edits
// (hooks.onMove / onLine / onPlace); the page makes them in Plant 3D and reads the drawing again.

/** Distance from (px, py) to the segment a-b, and the nearest point on it. */
function segNear(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  const x = ax + t * dx, y = ay + t * dy;
  return { d: Math.hypot(px - x, py - y), x, y };
}
const segDist = (px, py, ax, ay, bx, by) => segNear(px, py, ax, ay, bx, by).d;
const tidy = (v) => Math.round(v * 1e6) / 1e6;

/**
 * The P&ID object at drawing point (x, y), or -1. Objects with a stroke or fill edge within `tol`
 * drawing units are candidates; a symbol among them that the point is on wins (a valve sits on its
 * line, and is what a click there means), else the nearest. With no candidate, the smallest symbol
 * box with the point inside (a symbol clicked in its middle).
 */
export function pickAt(data, x, y, tol) {
  const objects = data.objects || [];
  const near = new Map();          // owner -> distance
  for (const list of [data.strokes || [], data.fills || []])
    for (const s of list) {
      const owner = s[0];
      if (owner < 0) continue;
      for (let i = 1; i + 3 < s.length; i += 2) {
        const d = segDist(x, y, s[i], s[i + 1], s[i + 2], s[i + 3]);
        if (d < tol && d < (near.get(owner) ?? Infinity)) near.set(owner, d);
      }
    }
  const inBox = (o) => o?.box && o.kind !== "line" &&
    x >= o.box[0] - tol && x <= o.box[2] + tol && y >= o.box[1] - tol && y <= o.box[3] + tol;
  const area = (o) => (o.box[2] - o.box[0]) * (o.box[3] - o.box[1]);
  let best = -1;
  for (const i of near.keys()) if (inBox(objects[i]) && (best < 0 || area(objects[i]) < area(objects[best]))) best = i;
  if (best >= 0) return best;
  let bestD = Infinity;
  for (const [i, d] of near) if (d < bestD) { bestD = d; best = i; }
  if (best >= 0) return best;
  objects.forEach((o, i) => { if (inBox(o) && (best < 0 || area(o) < area(objects[best]))) best = i; });
  return best;
}

/** The view (centre and scale) that shows box [minX, minY, maxX, maxY] in a w x h canvas, with a margin. */
export function fitView(box, w, h, margin = 0.06) {
  const bw = Math.max(box[2] - box[0], 1e-6), bh = Math.max(box[3] - box[1], 1e-6);
  const scale = Math.min(w / (bw * (1 + 2 * margin)), h / (bh * (1 + 2 * margin)));
  return { cx: (box[0] + box[2]) / 2, cy: (box[1] + box[3]) / 2, scale: Number.isFinite(scale) && scale > 0 ? scale : 1 };
}

/** v on the nearest grid line (step <= 0: unchanged). */
export const snapValue = (v, step) => (step > 0 ? tidy(Math.round(v / step) * step) : v);

/** p moved onto the horizontal or vertical through prev, whichever it is nearer to. */
export function ortho(prev, p) {
  return Math.abs(p[0] - prev[0]) >= Math.abs(p[1] - prev[1]) ? [p[0], prev[1]] : [prev[0], p[1]];
}

/**
 * Where a click at (x, y) lands, tol in drawing units:
 *   "vertex": a corner or end of a P&ID object's geometry (lines end there, symbols connect there)
 *   "on":     the nearest point on a P&ID line (or, with onAny, any object), kept on the grid along it
 *   "grid":   the nearest grid point (step 0: the point itself, kind "free")
 * Returns { x, y, kind, owner, dir } where dir is the direction of the segment for "on".
 */
export function snapPoint(data, x, y, { tol = 0, step = 0, vertices = true, onLines = true, onAny = false, exclude = -1 } = {}) {
  const objects = data?.objects || [];
  if (data && tol > 0) {
    let best = null, bestD = tol;
    if (vertices)
      for (const s of data.strokes || []) {
        if (s[0] < 0 || s[0] === exclude) continue;
        for (let i = 1; i + 1 < s.length; i += 2) {
          const d = Math.hypot(x - s[i], y - s[i + 1]);
          if (d < bestD) { bestD = d; best = { x: s[i], y: s[i + 1], kind: "vertex", owner: s[0] }; }
        }
      }
    if (best) return best;
    if (onLines) {
      bestD = tol;
      for (const s of data.strokes || []) {
        if (s[0] < 0 || s[0] === exclude || (!onAny && objects[s[0]]?.kind !== "line")) continue;
        for (let i = 1; i + 3 < s.length; i += 2) {
          const n = segNear(x, y, s[i], s[i + 1], s[i + 2], s[i + 3]);
          if (n.d >= bestD) continue;
          bestD = n.d;
          const ax = s[i], ay = s[i + 1], bx = s[i + 2], by = s[i + 3];
          let px = n.x, py = n.y;
          // Along a straight run the free coordinate still keeps to the grid.
          if (Math.abs(ay - by) < 1e-9) px = Math.min(Math.max(snapValue(px, step), Math.min(ax, bx)), Math.max(ax, bx));
          else if (Math.abs(ax - bx) < 1e-9) py = Math.min(Math.max(snapValue(py, step), Math.min(ay, by)), Math.max(ay, by));
          const len = Math.hypot(bx - ax, by - ay) || 1;
          best = { x: tidy(px), y: tidy(py), kind: "on", owner: s[0], dir: [(bx - ax) / len, (by - ay) / len] };
        }
      }
      if (best) return best;
    }
  }
  return step > 0 ? { x: snapValue(x, step), y: snapValue(y, step), kind: "grid", owner: -1 } : { x, y, kind: "free", owner: -1 };
}

/**
 * A line's grips: one on every corner point (each segment's two ends) and one in the middle of every
 * segment. { kind: "vertex", index } or { kind: "mid", index: segment }, with x, y.
 */
export function lineGrips(vertices) {
  const grips = (vertices || []).map(([x, y], index) => ({ kind: "vertex", index, x, y }));
  for (let i = 0; i + 1 < (vertices || []).length; i++)
    grips.push({ kind: "mid", index: i, x: (vertices[i][0] + vertices[i + 1][0]) / 2, y: (vertices[i][1] + vertices[i + 1][1]) / 2 });
  return grips;
}

/**
 * The line's corner points after dragging a grip. `to` is where the pointer is (already snapped for a
 * corner); `from` where the drag started. A corner grip stretches the line: the point goes to `to`
 * (with ortho, an end of the line stays square with its neighbour, an inner corner moves straight
 * across or up/down). A middle grip moves its segment by the drag, in whole grid steps and, with ortho,
 * along one axis; the neighbouring segments stretch. Repeated points are dropped.
 */
export function dragGrip(vertices, grip, from, to, { step = 0, ortho: square = false } = {}) {
  const v = vertices.map((p) => [p[0], p[1]]);
  if (grip.kind === "vertex") {
    const i = grip.index, last = v.length - 1;
    let p = [to[0], to[1]];
    if (square) {
      if (i === 0 && last > 0) p = ortho(v[1], p);
      else if (i === last && last > 0) p = ortho(v[last - 1], p);
      else p = ortho(v[i], p);
    }
    v[i] = [tidy(p[0]), tidy(p[1])];
  } else {
    let dx = snapValue(to[0] - from[0], step), dy = snapValue(to[1] - from[1], step);
    if (square) { if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0; }
    for (const k of [grip.index, grip.index + 1]) v[k] = [tidy(v[k][0] + dx), tidy(v[k][1] + dy)];
  }
  return v.filter((p, k) => !k || Math.hypot(p[0] - v[k - 1][0], p[1] - v[k - 1][1]) > 1e-9);
}

/** The grid lines to draw between lo and hi: every step, or every major step when steps are too close. */
export function gridLines(lo, hi, step, pxPerUnit, { minPx = 6, major = 8, max = 400 } = {}) {
  if (!(step > 0) || !(hi > lo)) return { every: 0, lines: [] };
  let every = step;
  while (every * pxPerUnit < minPx) every *= major;
  const first = Math.ceil(lo / every), last = Math.floor(hi / every);
  if (last - first > max) return { every, lines: [] };
  const lines = [];
  for (let k = first; k <= last; k++) lines.push(tidy(k * every));
  return { every, lines };
}

const ALIGN = { l: "left", c: "center", r: "right" };
const BASE = { b: "alphabetic", m: "middle", t: "top" };

/**
 * host: an element to fill.
 * hooks: onPick(index | -1, event) after a click in select mode; label(index) for the tooltip;
 *        canEdit() -> whether moving and drawing are allowed now;
 *        onMove(index, dx, dy), onLine(points), onPlace(point, rotationDeg), onReshape(index, vertices)
 *        to make an edit;
 *        onCursor({ x, y, kind } | null) as the pointer moves; onDraft(text) while drawing a line;
 *        onEscape() when Esc is pressed with nothing to cancel.
 */
export function createPidView(host, hooks = {}) {
  const canvas = document.createElement("canvas");
  canvas.className = "pid-canvas";
  canvas.tabIndex = 0;
  canvas.setAttribute("aria-label", "P&ID drawing. Drag to pan, scroll to zoom, click an object to choose it.");
  host.append(canvas);
  const ctx = canvas.getContext("2d");

  let data = null;
  let view = { cx: 0, cy: 0, scale: 1 };
  let chosen = new Set();
  let hover = -1;
  let all = null, mine = new Map(), fills = null, mineFill = new Map();  // Path2D caches
  let w = 0, h = 0, dpr = 1;

  let mode = "select";
  let grid = { step: 0.125, major: 8, show: true, snap: true };
  let useOrtho = true;
  let draft = [];               // line vertices so far
  let cursor = null;            // snapped pointer, in drawing units
  let rotation = 0;             // symbol mode, degrees; null = follow the line under the pointer
  let ghost = null;             // { index, dx, dy } while dragging, and after, until the drawing is read again
  let reshape = null;           // { index, vertices } while dragging a grip, and after, until the drawing is read again
  let hotGrip = null;           // the grip under the pointer
  let shiftDown = false;

  const colours = () => {
    const css = getComputedStyle(host);
    const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
    return { ink: v("--ink", "#17222c"), accent: v("--accent", "#0e6b54"), paper: v("--sheet", "#fff"),
      graphite: v("--graphite", "#5b6873"), rule: v("--rule", "#d6dde2"), caution: v("--caution", "#a15c00") };
  };

  function build() {
    all = new Path2D(); fills = new Path2D(); mine = new Map(); mineFill = new Map();
    const add = (path, s) => {
      path.moveTo(s[1], s[2]);
      for (let i = 3; i + 1 < s.length; i += 2) path.lineTo(s[i], s[i + 1]);
    };
    for (const s of data.strokes || []) {
      add(all, s);
      if (s[0] >= 0) { if (!mine.has(s[0])) mine.set(s[0], new Path2D()); add(mine.get(s[0]), s); }
    }
    for (const s of data.fills || []) {
      add(fills, s); fills.closePath();
      if (s[0] >= 0) { if (!mineFill.has(s[0])) mineFill.set(s[0], new Path2D()); const p = mineFill.get(s[0]); add(p, s); p.closePath(); }
    }
  }

  function resize() {
    const r = host.getBoundingClientRect();
    dpr = window.devicePixelRatio || 1;
    w = Math.max(1, Math.floor(r.width)); h = Math.max(1, Math.floor(r.height));
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    draw();
  }

  /** Drawing units -> canvas pixels (y up in the drawing, down on screen). */
  const toScreen = (x, y) => [(x - view.cx) * view.scale + w / 2, h / 2 - (y - view.cy) * view.scale];
  const toDrawing = (sx, sy) => [(sx - w / 2) / view.scale + view.cx, (h / 2 - sy) / view.scale + view.cy];
  const geo = (dx = 0, dy = 0) => ctx.setTransform(view.scale * dpr, 0, 0, -view.scale * dpr,
    (w / 2 + (dx - view.cx) * view.scale) * dpr, (h / 2 - (dy - view.cy) * view.scale) * dpr);
  const screen = () => ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  function drawTexts(c, only, dx = 0, dy = 0) {
    const vis = [...toDrawing(0, h), ...toDrawing(w, 0)];   // minX, minY, maxX, maxY
    for (const t of data.texts || []) {
      const [owner, tx, ty, size, rot, align, text] = t;
      if (only && !only.has(owner)) continue;
      const x = tx + dx, y = ty + dy;
      const px = size * view.scale;
      if (px < 2.5) continue;                                   // too small to read
      const reach = size * text.length;
      if (x + reach < vis[0] || x - reach > vis[2] || y + reach < vis[1] || y - reach > vis[3]) continue;
      const [sx, sy] = toScreen(x, y);
      c.save();
      c.translate(sx, sy);
      if (rot) c.rotate(-rot);
      c.font = `${px}px "Segoe UI", system-ui, sans-serif`;
      c.textAlign = ALIGN[align?.[0]] || "left";
      c.textBaseline = BASE[align?.[1]] || "alphabetic";
      c.fillText(text, 0, 0);
      c.restore();
    }
  }

  function drawGrid(col) {
    if (!grid.show || !(grid.step > 0)) return;
    const [x0, y0] = toDrawing(0, h), [x1, y1] = toDrawing(w, 0);
    const gx = gridLines(x0, x1, grid.step, view.scale, { major: grid.major });
    const gy = gridLines(y0, y1, grid.step, view.scale, { major: grid.major });
    if (!gx.lines.length && !gy.lines.length) return;
    const majorStep = grid.step * grid.major;
    const isMajor = (v) => gx.every < majorStep - 1e-9 && Math.abs(v / majorStep - Math.round(v / majorStep)) < 1e-6;
    screen();
    for (const strong of [false, true]) {
      ctx.beginPath();
      for (const x of gx.lines) if (isMajor(x) === strong) { const s = Math.round(toScreen(x, 0)[0]) + 0.5; ctx.moveTo(s, 0); ctx.lineTo(s, h); }
      for (const y of gy.lines) if (isMajor(y) === strong) { const s = Math.round(toScreen(0, y)[1]) + 0.5; ctx.moveTo(0, s); ctx.lineTo(w, s); }
      ctx.strokeStyle = col.rule;
      ctx.globalAlpha = strong ? 0.95 : 0.5;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function drawObject(i, col, { dx = 0, dy = 0, width = 3, alpha = 1, colour = col.accent } = {}) {
    geo(dx, dy);
    ctx.strokeStyle = ctx.fillStyle = colour;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = width / view.scale;
    if (mine.has(i)) ctx.stroke(mine.get(i));
    if (mineFill.has(i)) ctx.fill(mineFill.get(i));
    screen();
    ctx.fillStyle = colour;
    drawTexts(ctx, new Set([i]), dx, dy);
    ctx.globalAlpha = 1;
  }

  /** The chosen line's grips, when it can be edited now. */
  function grips() {
    if (mode !== "select" || chosen.size !== 1 || ghost || !hooks.canEdit?.()) return null;
    const [i] = chosen;
    const o = data?.objects?.[i];
    if (o?.kind !== "line" || !(o.vertices?.length >= 2)) return null;
    return { index: i, vertices: o.vertices, list: lineGrips(o.vertices) };
  }
  function gripAt(sx, sy) {
    const g = grips();
    if (!g) return null;
    let best = null, bestD = 7;
    for (const grip of g.list) {
      const [gx, gy] = toScreen(grip.x, grip.y);
      const d = Math.max(Math.abs(gx - sx), Math.abs(gy - sy));
      if (d <= bestD) { bestD = d; best = grip; }
    }
    return best && { ...best, line: g.index, vertices: g.vertices };
  }

  function drawGrips(col) {
    const g = grips();
    if (!g && !reshape) return;
    const vertices = reshape?.vertices || g.vertices;
    screen();
    if (reshape) {
      ctx.strokeStyle = col.accent;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      vertices.forEach(([x, y], k) => { const [sx, sy] = toScreen(x, y); if (k) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy); });
      ctx.stroke();
    }
    for (const grip of lineGrips(vertices)) {
      const [sx, sy] = toScreen(grip.x, grip.y);
      const hot = !reshape && hotGrip && hotGrip.kind === grip.kind && hotGrip.index === grip.index;
      ctx.fillStyle = hot ? col.caution : col.accent;
      ctx.strokeStyle = col.paper;
      ctx.lineWidth = 1;
      const [hw, hh] = grip.kind === "mid" ? [3.5, 3.5] : [4.5, 4.5];
      if (grip.kind === "mid") {         // a diamond: moves the segment
        ctx.beginPath(); ctx.moveTo(sx, sy - hh - 1); ctx.lineTo(sx + hw + 1, sy); ctx.lineTo(sx, sy + hh + 1); ctx.lineTo(sx - hw - 1, sy); ctx.closePath();
        ctx.fill(); ctx.stroke();
      } else {                           // a square: stretches the line at this point
        ctx.fillRect(sx - hw, sy - hh, hw * 2, hh * 2);
        ctx.strokeRect(sx - hw, sy - hh, hw * 2, hh * 2);
      }
    }
  }

  function drawMarker(col) {
    if (!cursor || mode === "select") return;
    screen();
    const [sx, sy] = toScreen(cursor.x, cursor.y);
    ctx.strokeStyle = cursor.kind === "vertex" || cursor.kind === "on" ? col.caution : col.accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (cursor.kind === "vertex") ctx.rect(sx - 5, sy - 5, 10, 10);
    else if (cursor.kind === "on") { ctx.moveTo(sx - 5, sy - 5); ctx.lineTo(sx + 5, sy + 5); ctx.moveTo(sx + 5, sy - 5); ctx.lineTo(sx - 5, sy + 5); }
    else { ctx.moveTo(sx - 8, sy); ctx.lineTo(sx + 8, sy); ctx.moveTo(sx, sy - 8); ctx.lineTo(sx, sy + 8); }
    ctx.stroke();
    if (mode === "symbol") {
      const r = (symbolRotation() * Math.PI) / 180;
      ctx.strokeStyle = col.accent;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(sx, sy, 14, 0, Math.PI * 2);
      ctx.moveTo(sx, sy); ctx.lineTo(sx + 22 * Math.cos(r), sy - 22 * Math.sin(r));
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function drawDraft(col) {
    if (mode !== "line" || !draft.length) return;
    screen();
    const pts = [...draft, ...(cursor ? [[cursor.x, cursor.y]] : [])].map(([x, y]) => toScreen(x, y));
    ctx.strokeStyle = col.accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.stroke();
    ctx.fillStyle = col.accent;
    for (const [x, y] of pts.slice(0, draft.length)) ctx.fillRect(x - 3, y - 3, 6, 6);
  }

  function draw() {
    if (!w) return;
    const col = colours();
    screen();
    ctx.fillStyle = col.paper;
    ctx.fillRect(0, 0, w, h);
    drawGrid(col);
    if (!data) { drawMarker(col); drawDraft(col); return; }
    if (!all) build();

    // Drawing coordinates straight onto the canvas; line widths are in pixels / scale.
    geo();
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.strokeStyle = col.ink; ctx.fillStyle = col.ink;
    ctx.globalAlpha = chosen.size || ghost ? 0.55 : 0.9;
    ctx.lineWidth = 1 / view.scale;
    ctx.stroke(all);
    ctx.fill(fills);
    screen();
    drawTexts(ctx, null);
    ctx.globalAlpha = 1;

    const marked = [...chosen, ...(hover >= 0 && !chosen.has(hover) && mode === "select" ? [hover] : [])];
    for (const i of marked) if ((!ghost || ghost.index !== i))
      drawObject(i, col, reshape?.index === i ? { width: 1.5, alpha: 0.35 } : { width: chosen.has(i) ? 3 : 2, alpha: chosen.has(i) ? 1 : 0.6 });
    if (ghost) {
      drawObject(ghost.index, col, { width: 1.5, alpha: 0.35 });
      drawObject(ghost.index, col, { dx: ghost.dx, dy: ghost.dy, width: 3 });
    }
    drawGrips(col);
    drawDraft(col);
    drawMarker(col);
  }

  function fit() {
    if (!data?.extents) return;
    view = fitView(data.extents, w, h);
    draw();
  }

  // ---------------------------------------------------------- snapping
  const tolUnits = () => 8 / view.scale;
  const snapStep = () => (grid.snap ? grid.step : 0);

  /** Where the pointer lands for the current mode. */
  function resolve(x, y) {
    if (mode === "line") {
      const p = snapPoint(data, x, y, { tol: tolUnits(), step: snapStep(), onAny: true });
      if (draft.length && p.kind !== "vertex" && p.kind !== "on" && useOrtho !== shiftDown) {
        const [ox, oy] = ortho(draft.at(-1), [p.x, p.y]);
        return { ...p, x: ox, y: oy };
      }
      return p;
    }
    if (mode === "symbol") return snapPoint(data, x, y, { tol: tolUnits(), step: snapStep(), vertices: false });
    return { x, y, kind: "free", owner: -1 };
  }

  /** Symbols turn with the line they are dropped on, unless turned by hand. */
  function symbolRotation() {
    if (rotation != null) return rotation;
    if (cursor?.kind === "on" && cursor.dir) return ((Math.round((Math.atan2(cursor.dir[1], cursor.dir[0]) * 180) / Math.PI / 90) * 90) % 180 + 180) % 180;
    return 0;
  }

  function draftText() {
    if (mode !== "line") return "";
    return draft.length ? `${draft.length} ${draft.length === 1 ? "point" : "points"}: click to add, double-click or Enter to finish, Backspace to undo, Esc to cancel.`
      : "Click where the line starts: on a symbol or line end to connect to it.";
  }

  function finishLine() {
    const pts = draft.filter((p, k) => !k || Math.hypot(p[0] - draft[k - 1][0], p[1] - draft[k - 1][1]) > 1e-9);
    draft = [];
    hooks.onDraft?.(draftText());
    draw();
    if (pts.length >= 2) hooks.onLine?.(pts);
  }

  // ---------------------------------------------------------- input
  let drag = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    const r = canvas.getBoundingClientRect();
    const [x, y] = toDrawing(e.clientX - r.left, e.clientY - r.top);
    let what = "pan";
    let index = -1;
    const grip = e.button === 0 ? gripAt(e.clientX - r.left, e.clientY - r.top) : null;
    if (grip) { what = "grip"; index = grip.line; }
    else if (e.button === 0 && mode === "select" && data && hooks.canEdit?.()) {
      index = pickAt(data, x, y, 5 / view.scale);
      if (index >= 0) what = "move";
    }
    drag = { what, index, grip, x: e.clientX, y: e.clientY, at: [x, y], cx: view.cx, cy: view.cy, moved: false, button: e.button };
  });

  canvas.addEventListener("pointermove", (e) => {
    shiftDown = e.shiftKey;
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.hypot(dx, dy) > 4) drag.moved = true;
      if (!drag.moved) return;
      if (drag.what === "grip") {
        const r = canvas.getBoundingClientRect();
        const [x, y] = toDrawing(e.clientX - r.left, e.clientY - r.top);
        const g = drag.grip;
        const to = g.kind === "vertex" ? snapPoint(data, x, y, { tol: tolUnits(), step: snapStep(), onAny: true, exclude: g.line }) : { x, y };
        const square = useOrtho !== e.shiftKey && !(g.kind === "vertex" && (to.kind === "vertex" || to.kind === "on"));
        const startAt = g.kind === "vertex" ? [g.x, g.y] : drag.at;
        reshape = { index: g.line, vertices: dragGrip(g.vertices, g, startAt, [to.x, to.y], { step: snapStep(), ortho: square }) };
        canvas.style.cursor = "grabbing";
        if (g.kind === "vertex") { const p = reshape.vertices[Math.min(g.index, reshape.vertices.length - 1)]; hooks.onCursor?.({ x: p[0], y: p[1], kind: to.kind }); }
        else hooks.onCursor?.({ x: reshape.vertices[g.index][0] - g.vertices[g.index][0], y: reshape.vertices[g.index][1] - g.vertices[g.index][1], kind: "delta" });
      } else if (drag.what === "move") {
        const r = canvas.getBoundingClientRect();
        const [x, y] = toDrawing(e.clientX - r.left, e.clientY - r.top);
        ghost = { index: drag.index, dx: snapValue(x - drag.at[0], snapStep()), dy: snapValue(y - drag.at[1], snapStep()) };
        canvas.style.cursor = "grabbing";
        hooks.onCursor?.({ x: ghost.dx, y: ghost.dy, kind: "delta" });
      } else {
        view.cx = drag.cx - dx / view.scale;
        view.cy = drag.cy + dy / view.scale;
      }
      draw();
      return;
    }
    pointer = [e.clientX, e.clientY];
    if (!hoverQueued) { hoverQueued = true; requestAnimationFrame(hoverNow); }
  });
  let pointer = null, hoverQueued = false;
  function hoverNow() {
    hoverQueued = false;
    if (!pointer || drag) return;
    const r = canvas.getBoundingClientRect();
    const [x, y] = toDrawing(pointer[0] - r.left, pointer[1] - r.top);
    if (mode !== "select") {
      cursor = resolve(x, y);
      canvas.style.cursor = "crosshair";
      hooks.onCursor?.(cursor);
      draw();
      return;
    }
    hooks.onCursor?.({ x, y, kind: "free" });
    if (!data) return;
    const grip = gripAt(pointer[0] - r.left, pointer[1] - r.top);
    const wasHot = hotGrip;
    hotGrip = grip;
    if (grip) {
      canvas.style.cursor = "move";
      canvas.title = grip.kind === "mid" ? "Drag to move this segment" : "Drag to stretch the line here";
      if (!wasHot || wasHot.kind !== grip.kind || wasHot.index !== grip.index) draw();
      return;
    }
    if (wasHot) hover = -2;           // refresh the cursor and the title below
    const at = pickAt(data, x, y, 5 / view.scale);
    if (at !== hover) {
      hover = at;
      canvas.style.cursor = at >= 0 ? (hooks.canEdit?.() ? "grab" : "pointer") : "";
      canvas.title = at >= 0 ? hooks.label?.(at) || "" : "";
      draw();
    }
  }

  canvas.addEventListener("pointerup", (e) => {
    const d = drag;
    drag = null;
    if (!d) return;
    canvas.style.cursor = "";
    if (d.what === "grip" && d.moved) {
      const changed = reshape && (reshape.vertices.length !== d.grip.vertices.length ||
        reshape.vertices.some((p, k) => Math.hypot(p[0] - d.grip.vertices[k][0], p[1] - d.grip.vertices[k][1]) > 1e-9));
      if (changed) hooks.onReshape?.(reshape.index, reshape.vertices);
      else { reshape = null; draw(); }
      return;
    }
    if (d.what === "grip") return;          // a click on a grip, no drag
    if (d.what === "move" && d.moved) {
      const g = ghost;
      if (g && (Math.abs(g.dx) > 1e-9 || Math.abs(g.dy) > 1e-9)) hooks.onMove?.(g.index, g.dx, g.dy);
      else { ghost = null; draw(); }
      return;
    }
    if (d.moved || d.button !== 0) return;
    const r = canvas.getBoundingClientRect();
    const [x, y] = toDrawing(e.clientX - r.left, e.clientY - r.top);
    if (mode === "line") {
      if (!hooks.canEdit?.()) return;
      const p = resolve(x, y);
      const last = draft.at(-1);
      if (!last || Math.hypot(p.x - last[0], p.y - last[1]) > 1e-9) draft.push([p.x, p.y]);
      hooks.onDraft?.(draftText());
      draw();
    } else if (mode === "symbol") {
      if (!hooks.canEdit?.()) return;
      const p = resolve(x, y);
      hooks.onPlace?.([p.x, p.y], symbolRotation(), p);
    } else if (data) {
      hooks.onPick?.(pickAt(data, x, y, 5 / view.scale), e);
    }
  });
  canvas.addEventListener("pointerleave", () => {
    cursor = null;
    hooks.onCursor?.(null);
    if (hover >= 0) hover = -1;
    draw();
  });
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const [x, y] = toDrawing(sx, sy);
    view.scale *= Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
    // Keep the drawing point under the pointer where it was.
    view.cx = x - (sx - w / 2) / view.scale;
    view.cy = y + (sy - h / 2) / view.scale;
    if (mode !== "select") cursor = resolve(x, y);
    draw();
  }, { passive: false });
  canvas.addEventListener("dblclick", (e) => {
    if (mode === "line") { e.preventDefault(); finishLine(); }
    else if (mode === "select") fit();
  });
  canvas.addEventListener("keydown", (e) => {
    shiftDown = e.shiftKey;
    if (mode === "line" && e.key === "Enter") { e.preventDefault(); return finishLine(); }
    if (mode === "line" && e.key === "Backspace" && draft.length) { e.preventDefault(); draft.pop(); hooks.onDraft?.(draftText()); return draw(); }
    if (e.key === "Escape") {
      e.preventDefault();
      if (drag?.what === "grip") { drag = null; reshape = null; return draw(); }
      if (ghost || reshape) return;
      if (mode === "line" && draft.length) { draft = []; hooks.onDraft?.(draftText()); return draw(); }
      return hooks.onEscape?.();
    }
    if (mode === "symbol" && (e.key === "r" || e.key === "R")) {
      e.preventDefault();
      rotation = ((rotation ?? symbolRotation()) + (e.shiftKey ? 270 : 90)) % 360;
      hooks.onRotate?.(rotation);
      return draw();
    }
    const step = 60 / view.scale;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key]) { view.cx += moves[e.key][0]; view.cy += moves[e.key][1]; }
    else if (e.key === "+" || e.key === "=") view.scale *= 1.25;
    else if (e.key === "-") view.scale /= 1.25;
    else if (e.key === "f" || e.key === "F" || e.key === "Home") return fit();
    else return;
    e.preventDefault();
    draw();
  });
  canvas.addEventListener("keyup", (e) => { shiftDown = e.shiftKey; });

  const ro = new ResizeObserver(() => resize());
  ro.observe(host);
  const scheme = window.matchMedia?.("(prefers-color-scheme: dark)");
  scheme?.addEventListener?.("change", draw);
  resize();

  return {
    /** Shows a snapshot. keepView keeps the camera (a reread of the same drawing). */
    setData(next, { keepView = false } = {}) {
      data = next;
      all = null;
      hover = -1;
      ghost = null;
      reshape = null;
      hotGrip = null;
      chosen = new Set([...chosen].filter((i) => i < (data?.objects?.length || 0)));
      if (keepView) draw(); else fit();
    },
    highlight(indexes) { chosen = new Set(indexes); draw(); },
    /** Zooms to one object, unless it is already well in view. */
    frame(index) {
      const b = data?.objects?.[index]?.box;
      if (!b) return;
      const [x0, y0] = toScreen(b[0], b[3]), [x1, y1] = toScreen(b[2], b[1]);
      const inView = x0 >= 0 && y0 >= 0 && x1 <= w && y1 <= h && (x1 - x0) > 12;
      if (inView) return draw();
      const pad = Math.max(b[2] - b[0], b[3] - b[1]) * 3 || 10;
      view = fitView([b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad], w, h, 0);
      draw();
    },
    /** "select" | "line" | "symbol". Leaving line mode drops an unfinished line. */
    setMode(next) {
      mode = next;
      draft = [];
      cursor = null;
      rotation = null;
      hover = -1;
      canvas.style.cursor = mode === "select" ? "" : "crosshair";
      hooks.onDraft?.(draftText());
      draw();
    },
    mode: () => mode,
    /** { step (drawing units), major (steps per major line), show, snap } */
    setGrid(next) { grid = { ...grid, ...next }; draw(); },
    setOrtho(on) { useOrtho = !!on; },
    /** Symbol mode: a fixed rotation in degrees, or null to follow the line under the pointer. */
    setRotation(deg) { rotation = deg; draw(); },
    /** The move just proposed failed or was refused: put the object back. */
    dropGhost() { ghost = null; reshape = null; draw(); },
    fit,
    redraw: draw,
    dispose() { ro.disconnect(); scheme?.removeEventListener?.("change", draw); canvas.remove(); },
  };
}
