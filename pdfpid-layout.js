// Turns a P&ID model read from a PDF (see ../pdfpid.js) into drawing units and an order of work.
// Pure functions, no DOM: checked by  node test/pdfpid.js
//
//   layoutPid(model, { origin: [x, y], width, step }) -> { symbols, lines, order, size }
//
// symbols: [{ id, x, y, rotationDeg, inline }]   x, y in drawing units, y up (the PDF's y is down)
// lines:   [{ id, points: [[x, y] ...] }]        corners included, horizontal and vertical segments only
// order:   [{ type: "symbol" | "line", id }]     the order to draw in: stand-alone symbols, lines (a branch after
//                                                the line it joins), then the in-line symbols that break into them

const EPS = 1e-6;

const snapTo = (v, step) => (step > 0 ? Math.round(v / step) * step : v);
const round = (v) => Math.round(v * 1e6) / 1e6;

/** Nearest point of a polyline to p: { point, segment, dist }. */
export function nearestOnPath(points, p) {
  let best = null;
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 < EPS ? 0 : Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2));
    const q = [ax + t * dx, ay + t * dy];
    const dist = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (!best || dist < best.dist) best = { point: q, segment: i, dist };
  }
  return best;
}

/**
 * Makes every segment horizontal or vertical. A corner that is only a little off its neighbour (within `tol`)
 * is moved onto its axis; the two ends stay where they are (they are on symbols), and where an end is
 * further off than that an elbow is inserted.
 */
export function orthogonal(points, tol) {
  const pts = points.map((p) => [p[0], p[1]]);
  for (let i = 1; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    if (Math.abs(bx - ax) <= tol && Math.abs(bx - ax) > 0) pts[i][0] = ax;
    else if (Math.abs(by - ay) <= tol && Math.abs(by - ay) > 0) pts[i][1] = ay;
  }
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = out[out.length - 1];
    const [bx, by] = pts[i];
    if (Math.abs(bx - ax) > EPS && Math.abs(by - ay) > EPS)
      out.push(Math.abs(bx - ax) >= Math.abs(by - ay) ? [bx, ay] : [ax, by]);
    out.push([bx, by]);
  }
  return out;
}

/** Drops repeated points and points in the middle of a straight run. */
export function simplify(points) {
  const pts = points.filter((p, i) => i === 0 || Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) > EPS);
  const out = [];
  for (const p of pts) {
    while (out.length >= 2) {
      const [a, b] = [out[out.length - 2], out[out.length - 1]];
      const straight = (Math.abs(a[0] - b[0]) < EPS && Math.abs(b[0] - p[0]) < EPS) || (Math.abs(a[1] - b[1]) < EPS && Math.abs(b[1] - p[1]) < EPS);
      if (!straight) break;
      out.pop();
    }
    out.push(p);
  }
  return out;
}

export function layoutPid(model, { origin = [0, 0], width = 30, step = 0 } = {}) {
  const aspect = model.sheet?.aspect > 0 ? model.sheet.aspect : 1.4;
  const height = width / aspect;
  const at = (x, y) => [origin[0] + x * width, origin[1] + (1 - y) * height];
  const grid = (p) => [snapTo(p[0], step), snapTo(p[1], step)];

  const items = new Map(model.items.map((i) => [i.id, i]));
  const lineById = new Map(model.lines.map((l) => [l.id, l]));
  const inlineOf = new Map();                       // item id -> line id
  for (const l of model.lines) for (const id of l.inline || []) if (items.has(id)) inlineOf.set(id, l.id);

  const pos = new Map(model.items.map((i) => [i.id, grid(at(i.x, i.y))]));
  const tol = Math.max(step, width / 200);           // closer than this to a line's axis counts as on it

  // Lines are laid out one after another so a branch can end on the line it joins.
  const done = new Map();                            // line id -> points
  const pending = [...model.lines];
  let guard = pending.length * pending.length + 4;
  while (pending.length && guard-- > 0) {
    const l = pending.shift();
    if (l.from && lineById.has(l.from) && !done.has(l.from)) { pending.push(l); continue; }
    if (l.to && lineById.has(l.to) && !done.has(l.to)) { pending.push(l); continue; }
    done.set(l.id, layoutLine(l));
  }
  for (const l of pending) done.set(l.id, layoutLine(l));   // a loop of branches: take them as they are

  function layoutLine(l) {
    let pts = l.points.map(([x, y]) => grid(at(x, y)));
    const end = (which, ref) => {
      if (!ref) return;
      const i = which === "from" ? 0 : pts.length - 1;
      if (items.has(ref)) pts[i] = pos.get(ref);
      else if (done.has(ref)) {
        const hit = nearestOnPath(done.get(ref), pts[i]);
        if (hit) pts[i] = grid(hit.point);
      }
    };
    end("from", l.from);
    end("to", l.to);
    return simplify(orthogonal(pts, tol));
  }

  // In-line symbols sit on their line, turned along it.
  const symbols = [];
  for (const i of model.items) {
    let [x, y] = pos.get(i.id);
    let rotationDeg = i.rotationDeg || 0;
    const owner = inlineOf.get(i.id);
    if (owner && done.get(owner)?.length > 1) {
      const path = done.get(owner);
      const hit = nearestOnPath(path, [x, y]);
      const [a, b] = [path[hit.segment], path[hit.segment + 1]];
      const horizontal = Math.abs(b[1] - a[1]) <= Math.abs(b[0] - a[0]);
      [x, y] = horizontal ? [snapTo(hit.point[0], step), a[1]] : [a[0], snapTo(hit.point[1], step)];
      rotationDeg = horizontal ? 0 : 90;
    }
    symbols.push({ id: i.id, x: round(x), y: round(y), rotationDeg, inline: Boolean(owner) });
  }

  const lines = model.lines.map((l) => ({ id: l.id, points: done.get(l.id).map(([x, y]) => [round(x), round(y)]) }));

  // Branches are drawn after the line they join; in-line symbols last, when their line exists.
  const order = [];
  for (const s of symbols) if (!s.inline) order.push({ type: "symbol", id: s.id });
  const placed = new Set();
  const addLine = (l, trail = new Set()) => {
    if (placed.has(l.id) || trail.has(l.id)) return;
    trail.add(l.id);
    for (const ref of [l.from, l.to]) if (ref && lineById.has(ref)) addLine(lineById.get(ref), trail);
    placed.add(l.id);
    order.push({ type: "line", id: l.id });
  };
  for (const l of model.lines) addLine(l);
  for (const s of symbols) if (s.inline) order.push({ type: "symbol", id: s.id });

  return { symbols, lines, order, size: [width, height], origin: [...origin] };
}
