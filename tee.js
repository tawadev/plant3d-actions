// Where a tee goes on a straight pipe: the geometry behind "Add tee here". No page or 3D code, so
// that it can be tested on its own (test/tee.js).

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (a, d, s) => [a[0] + d[0] * s, a[1] + d[1] * s, a[2] + d[2] * s];
const unit = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
const round = (v) => Math.round(v * 100) / 100;

const DIRECTIONS = [
  ["+Z", "Up (+Z)", [0, 0, 1]], ["-Z", "Down (-Z)", [0, 0, -1]],
  ["+X", "+X", [1, 0, 0]], ["-X", "-X", [-1, 0, 0]],
  ["+Y", "+Y", [0, 1, 0]], ["-Y", "-Y", [0, -1, 0]],
];

/** The directions a branch can leave a pipe in: those across it. Up comes first where it is one. */
export function branchDirections(start, end) {
  const axis = unit(sub(end, start));
  return DIRECTIONS.filter(([, , v]) => Math.abs(dot(v, axis)) < 0.5).map(([value, label, vec]) => ({ value, label, vec }));
}

/**
 * How to say where on the pipe a point is. For a pipe along X, Y or Z that is the coordinate on that
 * axis; for a sloped pipe, the distance from its first end.
 */
export function pipeScale(start, end) {
  const d = sub(end, start);
  const length = Math.hypot(...d);
  const axis = unit(d);
  const i = [0, 1, 2].find((k) => Math.abs(axis[k]) > 0.9999);
  if (i === undefined)
    return {
      label: "Distance from the pipe's first end", min: 0, max: round(length),
      valueOf: (p) => round(Math.min(length, Math.max(0, dot(sub(p, start), axis)))),
      pointAt: (v) => along(start, axis, v),
    };
  const lo = Math.min(start[i], end[i]), hi = Math.max(start[i], end[i]);
  return {
    label: `Position along ${"XYZ"[i]}`, min: round(lo), max: round(hi),
    valueOf: (p) => round(Math.min(hi, Math.max(lo, p[i]))),
    pointAt: (v) => start.map((c, k) => (k === i ? v : c)),
  };
}

/** A short stub showing where the branch would leave. */
export function branchStub(centre, vec, length) {
  return [centre, along(centre, vec, length)];
}
