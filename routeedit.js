// Geometry rules for editing a proposed route by hand. No Three.js, so it can be tested in Node.
// A route is a list of [x, y, z] points; every leg runs along X, Y or Z.

const AX = ["X", "Y", "Z"];

/** Index of the axis a leg runs along, or -1 when it is not straight along one axis. */
export function legAxis(a, b, tol = 1e-6) {
  let axis = -1;
  for (let i = 0; i < 3; i++)
    if (Math.abs(b[i] - a[i]) > tol) { if (axis >= 0) return -1; axis = i; }
  return axis;
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Drops repeated points and merges legs that lie on one line, so elbows are only where the route turns. */
export function clean(points, tol = 1e-6) {
  let pts = points.map((p) => p.slice());
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 1; i < pts.length; i++)
      if (dist(pts[i - 1], pts[i]) <= tol) { pts.splice(i, 1); changed = true; break; }
    if (changed) continue;
    for (let i = 1; i < pts.length - 1; i++) {
      const a1 = legAxis(pts[i - 1], pts[i], tol), a2 = legAxis(pts[i], pts[i + 1], tol);
      if (a1 >= 0 && a1 === a2) { pts.splice(i, 1); changed = true; break; }
    }
  }
  return pts;
}

/** Legs that can be dragged: every leg except the two that touch the nozzles. */
export function movableLegs(points) {
  const r = [];
  for (let i = 1; i < points.length - 2; i++) r.push(i);
  return r;
}

/**
 * Moves leg i (points[i] to points[i+1]) by `delta` along `axis`, keeping every leg square:
 * the legs on either side stretch, or a short jog is added where they cannot.
 */
export function moveLeg(points, i, axis, delta, tol = 1e-6) {
  if (i < 1 || i > points.length - 3) throw new Error("Only legs between two elbows can be moved.");
  const shift = (p) => { const q = p.slice(); q[axis] += delta; return q; };
  const out = [...points.slice(0, i + 1), shift(points[i]), shift(points[i + 1]), ...points.slice(i + 1)];
  return clean(out, tol);
}

export function length(points) {
  let s = 0;
  for (let i = 1; i < points.length; i++) s += dist(points[i - 1], points[i]);
  return s;
}

/** Axis-aligned leg against a box grown by `grow`: true when they overlap. */
function legHitsBox(a, b, min, max, grow) {
  for (let k = 0; k < 3; k++) {
    const lo = Math.min(a[k], b[k]), hi = Math.max(a[k], b[k]);
    if (hi <= min[k] - grow || lo >= max[k] + grow) return false;
  }
  return true;
}

const SKIP = new Set(["Connector", "Fastener", "Gasket", "BoltSet", "Weld"]);

/**
 * Checks an edited route. Returns { length, elbows, legs:[{axis, length, clash:[...titles], short}], problems, blocking }.
 *   boxes:   [{ min, max, handle, title, grow? }] obstacles (equipment, steel, existing pipe, no-piping boxes)
 *   grow:    pipe radius + clearance
 *   ends:    { from, to } equipment handles that own the two nozzles; ignored on the leg touching them
 *   startDir/endDir: direction of the first leg and of the last leg as planned (out of each nozzle)
 *   minInner: shortest leg between two elbows that the elbows fit on; minEnd: same for the end legs
 */
export function check(points, { boxes = [], grow = 0, ends = {}, startDir, endDir, minInner = 0, minEnd = 0, units = "in", tol = 1e-6 } = {}) {
  const n = points.length - 1;
  const legs = [];
  const problems = [];
  let blocking = false;
  const f = (v) => `${Math.round(v * 100) / 100} ${units}`;
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[i + 1];
    const axis = legAxis(a, b, tol);
    const L = dist(a, b);
    const own = new Set([i === 0 ? ends.from : null, i === n - 1 ? ends.to : null].filter(Boolean));
    const clash = [];
    for (const bx of boxes) {
      if (SKIP.has(bx.type)) continue;
      if (own.has(String(bx.handle).split("/")[0])) continue;
      if (legHitsBox(a, b, bx.min, bx.max, bx.grow ?? grow)) clash.push(bx.title || bx.type || bx.handle);
    }
    const isEnd = i === 0 || i === n - 1;
    const short = n > 1 && L < (isEnd ? minEnd : minInner) - tol;
    legs.push({ axis, length: L, clash: [...new Set(clash)], short });
    if (axis < 0) { problems.push(`Leg ${i + 1} is not straight along X, Y or Z.`); blocking = true; }
  }
  const dirOf = (a, b) => { const ax = legAxis(a, b, tol); return ax < 0 ? null : (b[ax] > a[ax] ? "+" : "-") + AX[ax]; };
  if (startDir && n >= 1 && dirOf(points[0], points[1]) !== startDir) {
    problems.push("The pipe must leave the first nozzle straight out. Move the leg back so the first leg points away from the nozzle.");
    blocking = true;
  }
  if (endDir && n >= 1 && dirOf(points[n], points[n - 1]) !== endDir) {
    problems.push("The pipe must reach the last nozzle straight on. Move the leg back so the last leg points away from that nozzle.");
    blocking = true;
  }
  legs.forEach((l, i) => {
    if (l.clash.length) problems.push(`Leg ${i + 1} runs into ${l.clash.slice(0, 3).join(", ")}${l.clash.length > 3 ? ` and ${l.clash.length - 3} more` : ""}.`);
  });
  legs.forEach((l, i) => {
    if (l.short) problems.push(`Leg ${i + 1} is ${f(l.length)}; the elbows need about ${f(i === 0 || i === n - 1 ? minEnd : minInner)}.`);
  });
  return { length: length(points), elbows: Math.max(0, n - 1), legs, problems, blocking };
}

/** Direction of leg i as "+X", "-Z" and so on. */
export function legDir(points, i, tol = 1e-6) {
  const a = points[i], b = points[i + 1];
  const ax = legAxis(a, b, tol);
  return ax < 0 ? null : (b[ax] > a[ax] ? "+" : "-") + AX[ax];
}

export const AXIS_NAMES = AX;
