// Plant 3D Bridge: 3D view of bridge results (Three.js, bundled in vendor/three-lite.js).
//
// This is a schematic built from what the bridge reports, not Plant 3D's real geometry:
// pipes are true size and position (from their two ports and nominal size), elbows bend through
// the corner they turn at, flanges and other inline parts are discs and short sleeves, equipment
// is drawn from its real solids when the data carries them, else from its bounding box (vertical
// vessels as cylinders), and everything else that is
// solid (steel, xrefs, AutoCAD solids) is a box. Plant 3D works Z-up; so does this view.
import {
  Scene, PerspectiveCamera, WebGLRenderer, Color, Vector3, Box3, Group, Mesh, LineSegments,
  MeshStandardMaterial, MeshBasicMaterial, LineBasicMaterial, CylinderGeometry, SphereGeometry, BoxGeometry,
  ConeGeometry, TubeGeometry, EdgesGeometry, QuadraticBezierCurve3, HemisphereLight, DirectionalLight,
  GridHelper, Raycaster, Vector2, Quaternion, MOUSE, OrbitControls,
} from "./vendor/three-lite.js";
import { moveLeg, movableLegs, check as checkRoute, legDir, legAxis, AXIS_NAMES } from "./routeedit.js";

const Z_UP = new Vector3(0, 0, 1);
// The classes for free-form triangles, taken from a built-in shape: three-lite does not export them.
const BufferGeometry = Object.getPrototypeOf(BoxGeometry);
const FloatAttribute = new BoxGeometry().attributes.position.constructor;
const DOUBLE_SIDED = 2;

// ------------------------------------------------------------ sizes
// Outside diameter from a nominal size: ASME B36.10 for inches, EN 10220 / ISO for DN (mm).
const NPS_OD = { 0.5: 0.84, 0.75: 1.05, 1: 1.315, 1.25: 1.66, 1.5: 1.9, 2: 2.375, 2.5: 2.875, 3: 3.5, 3.5: 4, 4: 4.5,
  5: 5.563, 6: 6.625, 8: 8.625, 10: 10.75, 12: 12.75, 14: 14, 16: 16, 18: 18, 20: 20, 24: 24, 30: 30, 36: 36 };
const DN_OD = { 15: 21.3, 20: 26.9, 25: 33.7, 32: 42.4, 40: 48.3, 50: 60.3, 65: 76.1, 80: 88.9, 100: 114.3, 125: 139.7,
  150: 168.3, 200: 219.1, 250: 273, 300: 323.9, 350: 355.6, 400: 406.4, 450: 457, 500: 508, 600: 610 };

/** Inches (or mm) as a number from a size like 4", 1-1/2", 3/4", 6"x4" (first size), 150. */
export function sizeNumber(text) {
  const s = String(text ?? "").replace(/["”]|in\b|mm\b|DN/gi, "").trim().split(/\s*x\s*/i)[0];
  const m = s.match(/^(\d+(?:\.\d+)?)?(?:[\s-]+)?(?:(\d+)\/(\d+))?$/);
  if (!m || (!m[1] && !m[2])) return NaN;
  return (m[1] ? Number(m[1]) : 0) + (m[2] ? Number(m[2]) / Number(m[3]) : 0);
}
export function pipeOD(size, units = "in") {
  const n = typeof size === "number" ? size : sizeNumber(size);
  if (Number.isNaN(n)) return units === "mm" ? 114.3 : 4.5;
  if (units === "mm") return DN_OD[n] ?? n * 1.1;
  return NPS_OD[n] ?? n + 0.5;
}

// ------------------------------------------------------------ palette (follows the page theme)
function palette() {
  const css = getComputedStyle(document.documentElement);
  const v = (name, fallback) => (css.getPropertyValue(name) || "").trim() || fallback;
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  return {
    background: v("--sheet", "#ffffff"),
    grid: v("--rule", "#d2d8db"),
    gridMajor: v("--rule-strong", "#b7c0c5"),
    accent: v("--accent", "#0e6b54"),
    caution: v("--caution", "#b86e00"),
    ink: v("--ink", "#17222c"),
    pipe: dark ? "#8fa9b8" : "#56778a",        // existing pipe: slate
    fitting: dark ? "#a9bfcc" : "#46677a",
    equipment: dark ? "#6f7f88" : "#c3ccd1",   // vessels, pumps
    steel: dark ? "#9a6a52" : "#8a5a44",       // structural steel, red-oxide primer
    other: dark ? "#5d6a72" : "#aab4ba",
    nozzleOpen: v("--accent", "#0e6b54"),
    nozzleShut: v("--graphite", "#5b6873"),
    highlight: v("--caution", "#b86e00"),
    fault: v("--fault", "#b42318"),
  };
}

// ------------------------------------------------------------ viewer
/**
 * Creates the 3D view inside `host`. Returns an object with clear(), add* helpers used by
 * buildModelScene, fit(), view(name), setLayer(name, visible) and dispose().
 * onPick(meta | null) is called when the user clicks an object (or empty space).
 * onRefresh() (optional) re-reads the drawing and rebuilds the scene; it adds a Refresh button.
 */
export function createViewer(host, { onPick, onRefresh } = {}) {
  const pal = palette();
  host.classList.add("v3d");
  host.innerHTML = `
    <canvas aria-label="3D view of the model. Drag to rotate, right-drag to pan, scroll to zoom."></canvas>
    <div class="v3d-labels" aria-hidden="true"></div>
    <div class="v3d-bar">
      <div class="v3d-left">
      ${onRefresh ? `<div class="v3d-group"><button type="button" data-act="refresh" title="Read the drawing again from Plant 3D">Refresh</button></div>` : ""}
      <div class="v3d-group" role="group" aria-label="View">
        <button type="button" data-view="iso" title="South-east isometric">Iso</button>
        <button type="button" data-view="plan" title="Plan, looking down">Plan</button>
        <button type="button" data-view="front" title="Elevation, looking north">Front</button>
        <button type="button" data-view="side" title="Elevation, looking west">Side</button>
        <button type="button" data-view="fit" title="Fit everything in view">Fit</button>
      </div>
      </div>
      <div class="v3d-group v3d-layers" role="group" aria-label="Show"></div>
    </div>
    <div class="v3d-pick" hidden></div>
    <p class="v3d-hint"><span class="v3d-read"></span><span>Drag to rotate, right-drag to pan, scroll to zoom. Click a part for details.</span></p>`;
  const canvas = host.querySelector("canvas");
  const labelsEl = host.querySelector(".v3d-labels");
  const pickEl = host.querySelector(".v3d-pick");
  const readEl = host.querySelector(".v3d-read");

  let renderer;
  try {
    renderer = new WebGLRenderer({ canvas, antialias: true });
  } catch (e) {
    host.innerHTML = `<p class="v3d-nogl">This browser could not start 3D graphics (WebGL). Turn on hardware acceleration in the browser settings, or use the table view.</p>`;
    throw e;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new Scene();
  scene.background = new Color(pal.background);
  const camera = new PerspectiveCamera(35, 1, 0.1, 1e7);
  camera.up.copy(Z_UP);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.PAN };
  controls.screenSpacePanning = true;

  scene.add(new HemisphereLight(0xffffff, 0x8a9399, 1.6));
  const sun = new DirectionalLight(0xffffff, 1.4);
  scene.add(sun);

  const root = new Group();
  scene.add(root);
  const layers = {};          // name -> { group, label, visible }
  const labels = [];          // { el, pos, layer }
  const pickables = [];
  let grid = null;
  let selected = null;
  const box = new Box3();

  function layer(name, label) {
    if (!layers[name]) {
      const group = new Group();
      root.add(group);
      layers[name] = { group, label, visible: true };
    }
    return layers[name].group;
  }

  const materials = new Map();
  function mat(color, { opacity = 1, emissive = false, flat = false } = {}) {
    const key = `${color}|${opacity}|${emissive}|${flat}`;
    if (!materials.has(key))
      materials.set(key, new MeshStandardMaterial({
        color, roughness: 0.55, metalness: 0.15, transparent: opacity < 1, opacity,
        // Faceted solids: shade each triangle flat, and show it from either side (mirrored blocks).
        ...(flat ? { flatShading: true, side: DOUBLE_SIDED } : {}),
        depthWrite: opacity >= 1, emissive: emissive ? new Color(color) : new Color(0), emissiveIntensity: emissive ? 0.35 : 0,
      }));
    return materials.get(key);
  }

  function addMesh(layerName, geometry, material, meta) {
    const m = new Mesh(geometry, material);
    if (meta) { m.userData.meta = meta; pickables.push(m); }
    layer(layerName).add(m);
    return m;
  }

  /** Cylinder of diameter d between points a and b. */
  function cylinder(layerName, a, b, d, color, meta, opts) {
    const A = new Vector3(...a), B = new Vector3(...b);
    const len = A.distanceTo(B);
    if (len < 1e-6) return null;
    const g = new CylinderGeometry(d / 2, d / 2, len, 20, 1);
    const m = addMesh(layerName, g, mat(color, opts), meta);
    m.position.copy(A).add(B).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), B.clone().sub(A).normalize());
    return m;
  }

  function sphere(layerName, p, d, color, meta, opts) {
    const m = addMesh(layerName, new SphereGeometry(d / 2, 18, 12), mat(color, opts), meta);
    m.position.set(...p);
    return m;
  }

  /** Bent pipe (elbow) from a to b turning at corner c, drawn as a smooth tube. */
  function bend(layerName, a, c, b, d, color, meta, opts) {
    const curve = new QuadraticBezierCurve3(new Vector3(...a), new Vector3(...c), new Vector3(...b));
    return addMesh(layerName, new TubeGeometry(curve, 16, d / 2, 20, false), mat(color, opts), meta);
  }

  function boxMesh(layerName, min, max, color, meta, opts = {}) {
    const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]].map((s) => Math.max(s, 0.01));
    const g = new BoxGeometry(...size);
    const m = addMesh(layerName, g, mat(color, opts), meta);
    m.position.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    if (opts.edges !== false) {
      const e = new LineSegments(new EdgesGeometry(g), new LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
      m.add(e);
    }
    return m;
  }

  /** A real shape: v = [x,y,z, ...] in model coordinates, t = triangle corner numbers. */
  function triangles(layerName, { v, t }, color, meta, opts = {}) {
    const g = new BufferGeometry();
    g.setAttribute("position", new FloatAttribute(v, 3));
    g.setIndex(t);
    g.computeVertexNormals();
    const m = addMesh(layerName, g, mat(color, { ...opts, flat: true }), meta);
    m.userData.flat = true;
    // Outlines at creases only, so that cylinders do not show their facets.
    m.add(new LineSegments(new EdgesGeometry(g, 35), new LineBasicMaterial({ color: pal.ink, transparent: true, opacity: 0.35 })));
    return m;
  }

  /** Vessel: a cylinder filling the box along its long axis. */
  function vessel(layerName, min, max, axis, color, meta, opts) {
    const c = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    const a = [...c], b = [...c];
    a[axis] = min[axis]; b[axis] = max[axis];
    const across = [0, 1, 2].filter((i) => i !== axis).map((i) => max[i] - min[i]);
    return cylinder(layerName, a, b, Math.min(...across), color, meta, opts);
  }

  /** Arrow-like cone at p pointing along dir (unit array). */
  function cone(layerName, p, dir, d, len, color, meta) {
    const g = new ConeGeometry(d / 2, len, 18);
    const m = addMesh(layerName, g, mat(color), meta);
    const D = new Vector3(...dir).normalize();
    m.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), D);
    m.position.set(...p).add(D.multiplyScalar(len / 2));
    return m;
  }

  function label(layerName, p, text, cls = "") {
    const el = document.createElement("span");
    el.className = "v3d-label " + cls;
    el.textContent = text;
    labelsEl.appendChild(el);
    labels.push({ el, pos: new Vector3(...p), layer: layerName });
  }

  function addGround(b) {
    if (grid) { scene.remove(grid); grid.geometry.dispose(); }
    const size = Math.max(b.max.x - b.min.x, b.max.y - b.min.y) * 1.3 || 100;
    const step = niceStep(size / 20);
    const n = Math.max(2, Math.round(size / step));
    grid = new GridHelper(n * step, n, new Color(pal.gridMajor), new Color(pal.grid));
    grid.rotation.x = Math.PI / 2;     // XY plane, Z up
    grid.position.set((b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, b.min.z - 0.01);
    grid.material.transparent = true;
    grid.material.opacity = 0.7;
    scene.add(grid);
  }

  function bounds() {
    box.makeEmpty();
    for (const l of Object.values(layers)) if (l.visible) box.expandByObject(l.group);
    if (box.isEmpty()) box.expandByObject(root);
    return box;
  }

  /**
   * Camera presets. Plant 3D's default isometric looks from the south-east (from +X, -Y, +Z).
   * `around` frames one box instead of the whole model.
   */
  function view(name = "iso", around = null) {
    const all = bounds();
    if (all.isEmpty()) return;
    const b = around || all;
    const center = b.getCenter(new Vector3());
    const radius = b.getSize(new Vector3()).length() / 2 || 50;
    const dirs = { iso: [1, -1, 0.85], plan: [0, -0.0001, 1], front: [0, -1, 0.0001], side: [1, 0, 0.0001] };
    const d = new Vector3(...(dirs[name] || dirs.iso)).normalize();
    // Plan and elevations read best nearly flat: a long lens from further away.
    camera.fov = name === "iso" ? 35 : 12;
    const dist = radius / Math.sin((camera.fov * Math.PI) / 360) * 0.86;
    camera.position.copy(center).add(d.multiplyScalar(dist));
    // Far enough to keep the whole model in view when framing one object in it.
    camera.near = dist / 200; camera.far = Math.max(dist * 20, all.getSize(new Vector3()).length() * 4);
    camera.updateProjectionMatrix();
    controls.target.copy(center);
    sun.position.copy(center).add(new Vector3(0.6, -0.4, 1).multiplyScalar(radius * 3));
    controls.update();
    render();
  }

  function fit() { view(lastView === "fit" ? "iso" : lastView); }
  /** Looks at one box {min, max}, with some of its surroundings. */
  function frame({ min, max }) {
    const b = new Box3(new Vector3(...min), new Vector3(...max));
    b.expandByScalar(b.getSize(new Vector3()).length() * 0.35);
    view(lastView, b);
  }
  let lastView = "iso";

  function render() {
    renderer.render(scene, camera);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const v = new Vector3();
    for (const l of labels) {
      if (!layers[l.layer]?.visible) { l.el.style.display = "none"; continue; }
      v.copy(l.pos).project(camera);
      const show = v.z < 1 && v.x > -1.1 && v.x < 1.1 && v.y > -1.1 && v.y < 1.1;
      l.el.style.display = show ? "" : "none";
      if (show) l.el.style.transform = `translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px) translate(-50%, -130%)`;
    }
  }

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    render();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  controls.addEventListener("change", render);

  // ---- picking: a click (not a drag) selects the object under the cursor
  const ray = new Raycaster();
  let down = null;
  function rayAt(e) {
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    return ray.ray;
  }
  function hitAt(e, meshes = pickables) {
    rayAt(e);
    return ray.intersectObjects(meshes.filter((m) => visibleUp(m)), false)[0] || null;
  }
  /** Screen position (px, relative to the canvas) of a world point. */
  function toScreen(p) {
    const q = new Vector3(...p).project(camera);
    return [((q.x + 1) / 2) * canvas.clientWidth, ((1 - q.y) / 2) * canvas.clientHeight];
  }

  // A dragger (set by editRoute) can claim a left-button press before the orbit controls see it.
  let dragger = null, dragging = false;
  canvas.addEventListener("pointerdown", (e) => {
    down = [e.clientX, e.clientY];
    if (e.button !== 0 || !dragger) return;
    if (dragger.grab(e)) {
      dragging = true;
      controls.enabled = false;
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = "grabbing";
    }
  }, { capture: true });
  canvas.addEventListener("pointermove", (e) => {
    if (dragging) return dragger.move(e);
    if (dragger && !e.buttons) canvas.style.cursor = dragger.over(e) ? "move" : "";
  });
  function endDrag(e, cancel) {
    if (!dragging) return false;
    dragging = false;
    controls.enabled = true;
    canvas.style.cursor = "";
    if (e?.pointerId != null && canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    dragger.drop(cancel);
    down = null;            // a drag is not a click
    return true;
  }
  canvas.addEventListener("pointercancel", (e) => endDrag(e, true));
  host.addEventListener("keydown", (e) => { if (e.key === "Escape") endDrag(null, true); });
  canvas.tabIndex = 0;
  canvas.addEventListener("pointerup", (e) => {
    if (endDrag(e, false)) return;
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || e.button !== 0) return;
    const hit = hitAt(e);
    select(hit ? hit.object : null, hit?.point.toArray());
  });
  function visibleUp(o) { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; }

  function select(mesh, point) {
    if (selected) { selected.material = selected.userData.baseMaterial; selected = null; }
    if (mesh) {
      mesh.userData.baseMaterial = mesh.material;
      mesh.material = mat(pal.highlight, { emissive: true, flat: !!mesh.userData.flat });
      selected = mesh;
    }
    const meta = mesh?.userData.meta || null;
    pickEl.hidden = !meta;
    if (meta) {
      pickEl.innerHTML = `<strong></strong><dl></dl><div class="v3d-pick-btns"></div>`;
      pickEl.querySelector("strong").textContent = meta.title;
      const dl = pickEl.querySelector("dl");
      for (const [k, v] of meta.rows || []) {
        if (v == null || v === "") continue;
        const dt = document.createElement("dt"); dt.textContent = k;
        const dd = document.createElement("dd"); dd.textContent = v;
        dl.append(dt, dd);
      }
    }
    onPick?.(meta, pickEl.querySelector(".v3d-pick-btns"), point);
    render();
  }

  // ---- toolbar
  let refreshing = false;
  async function refresh(btn) {
    if (refreshing || !onRefresh) return;
    refreshing = true;
    btn.disabled = true;
    btn.textContent = "Refreshing…";
    try {
      await onRefresh();          // re-reads the drawing and calls buildModelScene(..., { keepCamera: true })
    } catch (e) {
      readEl.textContent = `Refresh failed: ${e?.message ?? e}. `;
      readEl.classList.add("err");
    } finally {
      refreshing = false;
      btn.disabled = false;
      btn.textContent = "Refresh";
    }
  }
  host.querySelector(".v3d-bar").addEventListener("click", (e) => {
    const r = e.target.closest("button[data-act=refresh]");
    if (r) return refresh(r);
    const b = e.target.closest("button[data-view]");
    if (!b) return;
    if (b.dataset.view !== "fit") lastView = b.dataset.view;
    fit();
  });

  function buildLayerToggles() {
    const box = host.querySelector(".v3d-layers");
    box.innerHTML = "";
    for (const [name, l] of Object.entries(layers)) {
      if (!l.label || !l.group.children.length) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = l.label;
      b.setAttribute("aria-pressed", String(l.visible));
      b.onclick = () => {
        l.visible = !l.visible;
        if (l.visible) hidden.delete(name); else hidden.add(name);
        l.group.visible = l.visible;
        b.setAttribute("aria-pressed", String(l.visible));
        if (selected && !visibleUp(selected)) select(null);
        render();
      };
      box.appendChild(b);
    }
  }

  /** A problem to show under the view, until the next refresh. */
  function warn(text) {
    readEl.textContent = text + " ";
    readEl.classList.add("err");
  }

  /** Removes everything in one layer (meshes, pick targets, labels) so it can be drawn again. */
  function clearLayer(name) {
    const l = layers[name];
    if (!l) return;
    if (selected && selected.parent === l.group) select(null);
    for (const o of l.group.children) o.geometry?.dispose();
    for (let i = pickables.length - 1; i >= 0; i--) if (pickables[i].parent === l.group) pickables.splice(i, 1);
    l.group.clear();
    for (let i = labels.length - 1; i >= 0; i--) if (labels[i].layer === name) { labels[i].el.remove(); labels.splice(i, 1); }
  }

  function setHint(text) {
    const h = host.querySelector(".v3d-hint");
    h.lastChild.textContent = text ?? "Drag to rotate, right-drag to pan, scroll to zoom. Click a part for details.";
  }

  function clear() {
    select(null);
    dragger = null;
    setHint();
    root.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    root.clear();
    for (const k of Object.keys(layers)) delete layers[k];
    pickables.length = 0;
    labels.length = 0;
    labelsEl.innerHTML = "";
  }

  // Layer visibility survives a refresh: remember what was switched off.
  const hidden = new Set();
  let framed = false;
  function finish({ keepCamera = false } = {}) {
    for (const [name, l] of Object.entries(layers)) {
      l.visible = !hidden.has(name);
      l.group.visible = l.visible;
    }
    const b = bounds();
    if (!b.isEmpty()) addGround(b);
    buildLayerToggles();
    readEl.classList.remove("err");
    readEl.textContent = `Read from Plant 3D at ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}. `;
    resize();
    if (keepCamera && framed) render();
    else { view(lastView); framed = true; }
  }

  function dispose() {
    ro.disconnect();
    clear();
    for (const m of materials.values()) m.dispose();
    controls.dispose();
    renderer.dispose();
  }

  return {
    pal, layer, cylinder, sphere, bend, boxMesh, triangles, vessel, cone, label, clear, clearLayer, finish, view, fit, frame, render, select, dispose,
    setHint, warn, rayAt, hitAt, toScreen, mat, setDragger: (d) => { dragger = d; },
  };
}

function niceStep(x) {
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const f = x / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}

// ------------------------------------------------------------ scene from bridge results
const key = (p) => p.map((v) => Math.round(v * 100) / 100).join(",");
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lenOf = (a) => Math.hypot(...a);
const unit = (a) => { const l = lenOf(a) || 1; return a.map((v) => v / l); };
const addv = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const AXES = { "+X": [1, 0, 0], "-X": [-1, 0, 0], "+Y": [0, 1, 0], "-Y": [0, -1, 0], "+Z": [0, 0, 1], "-Z": [0, 0, -1] };
// In a view of several drawings a handle reads "Drawing.dwg|handle".
const shortHandle = (h) => String(h).split("|").pop();
const PIPING_TYPES = new Set(["Pipe", "PipeInlineAsset", "Connector", "Fastener", "Gasket", "BoltSet", "Weld"]);

/** Where the axes through two ports meet (closest approach), or null if they are parallel or miss each other. */
export function axesMeet(p1, d1, p2, d2) {
  if (!d1 || !d2) return null;
  const w = sub(p1, p2);
  const a = dot(d1, d1), b = dot(d1, d2), c = dot(d2, d2), d = dot(d1, w), e = dot(d2, w);
  const den = a * c - b * b;
  if (Math.abs(den) < 1e-9 * a * c) return null;
  const t = (b * e - c * d) / den, s = (a * e - b * d) / den;
  const P = addv(p1, d1, t), Q = addv(p2, d2, s);
  const span = lenOf(sub(p2, p1));
  if (lenOf(sub(P, Q)) > 1e-3 * span + 1e-6) return null;            // skew: not an elbow's axes
  const m = P.map((x, i) => (x + Q[i]) / 2);
  if (lenOf(sub(m, p1)) > 10 * span || lenOf(sub(m, p2)) > 10 * span) return null;
  return m;
}

/**
 * Where a two-port fitting turns. Best: where its two ports' axes meet. Else along the run that enters
 * at one port (the straight part joined there), opposite the other port. Else a guess for square legs.
 */
export function elbowCorner(p1, p2, runDir, d1 = null, d2 = null) {
  const meet = axesMeet(p1, d1, p2, d2);
  if (meet) return meet;
  for (const [a, b] of [[p1, p2], [p2, p1]]) {
    const d = runDir.get(key(a));
    if (d) return addv(a, d, dot(sub(b, a), d));
  }
  // No neighbouring pipe: assume the legs are axis-aligned and take the first axis that differs.
  const diff = sub(p2, p1).map(Math.abs);
  const i = diff.findIndex((v) => v > 1e-6);
  const c = [...p1];
  c[i] = p2[i];
  return c;
}

/**
 * Builds the model in the viewer.
 *   parts   - p3d_model_list_parts(includePorts) result
 *   extents - p3d_model_extents result (equipment, steel and other solids as boxes, and routing zones)
 *   points  - p3d_list_connection_points result (nozzles with direction and open/connected)
 *   route   - { points, pipeOD, from, to } planned route to show as the proposal
 *   routes  - [{ points, size, name }] several proposed routes, shown together (not editable)
 *   highlight - handles to show in the caution colour (for example pipe just created)
 *   picks     - [{ position, size, text }] connection points chosen as pipe ends, ringed and lettered (not shown while a route is)
 *   frame   - {min, max} box to look at instead of the whole model
 *   keepCamera - keep the current view (used by Refresh) instead of re-framing the model
 */
export function buildModelScene(v, { parts, extents, points, route, routes = [], highlight = [], picks = [], units = "in", keepCamera = false, frame = null } = {}) {
  const pal = v.pal;
  v.clear();
  v.layer("route", "Proposed route");
  v.layer("pipe", "Piping");
  v.layer("equipment", "Equipment");
  v.layer("nozzles", "Nozzles");
  v.layer("steel", "Steel and other");
  v.layer("prefer", "Preferred space");
  v.layer("keepout", "No-piping");
  const hl = new Set(highlight);
  const focus = route?.points?.length >= 2 || routes.length > 0 || highlight.length > 0;   // fade the surroundings so the subject stands out
  const ov = extents?.overallMin && extents?.overallMax ? lenOf(sub(extents.overallMax, extents.overallMin)) : 0;
  const partList = parts?.parts || [];
  const tags = new Map(partList.filter((p) => p.Tag).map((p) => [p.handle, p.Tag]));
  const stats = { pipes: 0, fittings: 0, equipment: 0, other: 0 };

  // Direction of the straight run at each end of a pipe (or other straight two-port part: flange,
  // valve, reducer), to bend elbows the right way when their ports give no direction.
  const runDir = new Map();
  const straightPart = (p) => {
    if (p.ports?.length !== 2) return false;
    const [a, b] = p.ports;
    if (lenOf(sub(b.position, a.position)) < 1e-6) return false;      // a weld: both ports at one point
    if (p.type === "Pipe") return true;
    if (a.direction && b.direction) return Math.abs(dot(unit(a.direction), unit(b.direction))) > 0.9999;
    return sub(b.position, a.position).filter((x) => Math.abs(x) > 1e-4).length <= 1;
  };
  for (const pipesNow of [true, false])     // pipes first: a fitting only fills an end no pipe gave
    for (const p of partList)
      if ((p.type === "Pipe") === pipesNow && straightPart(p)) {
        const d = unit(sub(p.ports[1].position, p.ports[0].position));
        for (const q of p.ports) if (pipesNow || !runDir.has(key(q.position))) runDir.set(key(q.position), d);
      }

  for (const p of partList) {
    const ports = (p.ports || []).map((x) => x.position);
    const dirs = (p.ports || []).map((x) => x.direction ? unit(x.direction) : null);
    if (p.type === "Equipment" || p.type === "Connector" || ports.length === 0) continue;
    const od = pipeOD(p.Size, units);
    const meta = {
      handle: p.handle,
      title: p.ShortDescription || p.type,
      rows: [["Drawing", p.drawing], ["Handle", shortHandle(p.handle)], ["Type", p.type], ["Size", p.Size], ["Spec", p.Spec], ["Line", p.LineNumberTag], ["Tag", p.Tag], ["Description", p.PartFamilyLongDesc]],
    };
    const color = hl.has(p.handle) ? pal.highlight : p.type === "Pipe" ? pal.pipe : pal.fitting;
    const desc = `${p.ShortDescription || ""} ${p.PartFamilyLongDesc || ""}`.toUpperCase();
    if (p.type === "Pipe" && ports.length === 2) {
      meta.pipe = { handle: p.handle, start: ports[0], end: ports[1], size: p.Size, spec: p.Spec, line: p.LineNumberTag, od };
      v.cylinder("pipe", ports[0], ports[1], od, color, meta);
      stats.pipes++;
      continue;
    }
    stats.fittings++;
    if (ports.length === 2) {
      const d = sub(ports[1], ports[0]);
      const straight = [0, 1, 2].filter((i) => Math.abs(d[i]) > 1e-4).length <= 1;
      if (!straight) {
        v.bend("pipe", ports[0], elbowCorner(ports[0], ports[1], runDir, dirs[0], dirs[1]), ports[1], od, color, meta);
      } else if (desc.includes("FLANGE")) {
        // Weld-neck flange: the hub plus the flange disc at the joint face.
        const u = unit(d), L = lenOf(d), t = Math.min(L * 0.45, od * 0.35);
        v.cylinder("pipe", ports[0], addv(ports[0], u, t), od * 2.2, color, meta);
        v.cylinder("pipe", addv(ports[0], u, t), ports[1], od * 1.15, color, meta);
      } else if (desc.includes("REDUC")) {
        v.cylinder("pipe", ports[0], ports[1], od * 1.05, color, meta);
      } else {
        v.cylinder("pipe", ports[0], ports[1], od * (desc.includes("VALVE") ? 1.6 : 1.2), color, meta);
        if (desc.includes("VALVE")) v.sphere("pipe", ports[0].map((x, i) => (x + ports[1][i]) / 2), od * 1.9, color, meta);
      }
    } else if (ports.length === 3) {
      // Tee: run S1-S2, branch from the run to S3.
      v.cylinder("pipe", ports[0], ports[1], od, color, meta);
      const u = unit(sub(ports[1], ports[0]));
      const foot = addv(ports[0], u, dot(sub(ports[2], ports[0]), u));
      v.cylinder("pipe", foot, ports[2], od, color, meta);
    } else {
      for (const q of ports) v.sphere("pipe", q, od * 1.3, color, meta);
    }
  }

  for (const it of extents?.items || []) {
    if (PIPING_TYPES.has(it.type)) continue;
    const size = sub(it.max, it.min);
    if (it.type === "Equipment") {
      stats.equipment++;
      const tag = tags.get(it.handle);
      const meta = { handle: it.handle, title: tag || "Equipment", rows: [["Drawing", it.drawing], ["Handle", shortHandle(it.handle)], ["Tag", tag], ["Size", size.map((s) => Math.round(s * 10) / 10).join(" × ") + " " + units]] };
      // A long box whose other two sides are nearly equal is a vessel: draw it as a cylinder.
      const order = [0, 1, 2].sort((a, b) => size[b] - size[a]);
      const [L, s1, s2] = order.map((i) => size[i]);
      const isVessel = L > 1.25 * s1 && Math.abs(s1 - s2) / Math.max(s1, s2) < 0.12;
      const marked = hl.has(it.handle);
      const eqColor = marked ? pal.highlight : pal.equipment;
      const eqOpts = { opacity: marked ? 0.95 : focus ? 0.55 : 0.92 };
      // A real shape stays opaque: see-through solids show their insides and read as clutter.
      if (it.mesh) v.triangles("equipment", it.mesh, eqColor, meta);
      else if (isVessel) v.vessel("equipment", it.min, it.max, order[0], eqColor, meta, eqOpts);
      else v.boxMesh("equipment", it.min, it.max, eqColor, meta, eqOpts);
      if (tag) v.label("equipment", [(it.min[0] + it.max[0]) / 2, (it.min[1] + it.max[1]) / 2, it.max[2]], tag, "eq");
    } else {
      stats.other++;
      const steel = /curve|beam|member|steel|struct|column|imp/i.test(it.type);
      v.boxMesh("steel", it.min, it.max, steel ? pal.steel : pal.other,
        { handle: it.handle.split("/")[0], title: steel ? "Structural member" : it.type, rows: [["Drawing", it.drawing], ["Handle", shortHandle(it.handle)], ["Type", it.type], ["Layer", it.layer]] },
        { opacity: focus ? 0.22 : steel ? 1 : 0.5, edges: !steel });
    }
  }

  // Routing zones: where pipes are wanted (green) and where they may not go (red). Not clickable, so
  // that parts inside them still are.
  for (const z of extents?.zones || []) {
    const prefer = z.kind === "prefer";
    const layerName = prefer ? "prefer" : "keepout";
    v.boxMesh(layerName, z.min, z.max, prefer ? pal.accent : pal.fault, null, { opacity: prefer ? 0.08 : 0.16 });
    v.label(layerName, [(z.min[0] + z.max[0]) / 2, (z.min[1] + z.max[1]) / 2, z.max[2]],
      z.kind === "headroom" ? `${z.name}: ${z.note}` : z.name, `zone ${layerName}`);
  }

  for (const item of points?.items || []) {
    if (item.type !== "Equipment") continue;
    for (const port of item.ports || []) {
      const dir = AXES[port.direction];
      const od = pipeOD(port.nominalDiameter, units);
      const color = port.connected ? pal.nozzleShut : pal.nozzleOpen;
      const meta = {
        handle: item.handle,
        port: { name: port.name, connected: !!port.connected },
        title: `${item.Tag || "Equipment"} ${port.nozzle || port.name}`,
        rows: [["Nozzle", port.nozzle], ["Port", port.name], ["Size", port.nominalDiameter != null ? `${port.nominalDiameter} ${units}` : ""], ["End", port.endType], ["Rating", port.pressureClass], ["Faces", port.direction], ["State", port.connected ? "Connected" : "Open"]],
      };
      if (dir) v.cone("nozzles", port.position, dir, od * 1.6, od * 1.8, color, meta);
      else v.sphere("nozzles", port.position, od * 1.4, color, meta);
      if (!port.connected) v.label("nozzles", port.position, `${item.Tag ? item.Tag + " " : ""}${port.nozzle || port.name}`, "nz");
    }
  }

  // Connection points the user has chosen as the two ends of a pipe: a ring and a letter.
  for (const p of route?.points?.length >= 2 ? [] : picks) {
    v.sphere("picks", p.position, pipeOD(p.size, units) * 2.4, pal.accent, null, { emissive: true, opacity: 0.45 });
    v.label("picks", p.position, p.text, "end");
  }

  if (route?.points?.length >= 2 && route.edit) {
    editRoute(v, { route, extents, units, overall: ov, tags });
  } else if (route?.points?.length >= 2) {
    const pts = route.points;
    const od = route.pipeOD || pipeOD(route.size, units);
    // Never thinner than about 1/150 of the model, so a small line still shows in a big model.
    const span = ov || lenOf(sub(pts[pts.length - 1], pts[0])) * 2;
    const shown = Math.max(od, span / 150);
    const meta = { title: "Proposed route", rows: [["Length", route.length != null ? `${Math.round(route.length * 100) / 100} ${units}` : ""], ["Elbows", route.elbowCount], ["Points", pts.length]] };
    meta.rows.push(["Pipe OD", `${Math.round(od * 1000) / 1000} ${units}${shown > od ? " (drawn thicker to stand out)" : ""}`]);
    for (let i = 1; i < pts.length; i++) v.cylinder("route", pts[i - 1], pts[i], shown, pal.accent, meta, { emissive: true });
    for (let i = 1; i < pts.length - 1; i++) v.sphere("route", pts[i], shown, pal.accent, meta, { emissive: true });
    v.label("route", pts[0], route.fromLabel || "A", "end");
    v.label("route", pts[pts.length - 1], route.toLabel || "B", "end");
    drawValves(v, route.valves, pts, shown, units);
  }

  for (const r of routes) {
    if (!(r.points?.length >= 2)) continue;
    const shown = Math.max(pipeOD(r.size, units), (ov || 300) / 150);
    const meta = { title: r.name || "Proposed route", rows: [["Size", r.size], ["Points", r.points.length]] };
    for (let i = 1; i < r.points.length; i++) v.cylinder("route", r.points[i - 1], r.points[i], shown, pal.accent, meta, { emissive: true });
    for (let i = 1; i < r.points.length - 1; i++) v.sphere("route", r.points[i], shown, pal.accent, meta, { emissive: true });
    if (r.name) {
      // Label the middle of the longest leg, where lines are easiest to tell apart.
      let at = 1;
      for (let i = 2; i < r.points.length; i++)
        if (lenOf(sub(r.points[i], r.points[i - 1])) > lenOf(sub(r.points[at], r.points[at - 1]))) at = i;
      v.label("route", r.points[at].map((x, k) => (x + r.points[at - 1][k]) / 2), r.name, "end");
    }
  }

  v.finish({ keepCamera });
  if (frame) v.frame(frame);
  const problem = extents?.rulesError || extents?.zoneWarning;
  if (problem) v.warn(problem);
  return stats;
}

// ------------------------------------------------------------ valves on the proposed route
/** Where a valve sits on a route: the planner's position while the route is unchanged, else as far along it as the P&ID puts it. */
export function valveAt(valve, points) {
  if (valve.position) return valve.position;
  let s = (valve.at ?? 0.5) * routeLength(points);
  for (let i = 1; i < points.length; i++) {
    const len = lenOf(sub(points[i], points[i - 1]));
    if (s <= len || i === points.length - 1) {
      const t = len > 0 ? Math.min(Math.max(s / len, 0), 1) : 0;
      return points[i - 1].map((x, k) => x + (points[i][k] - x) * t);
    }
    s -= len;
  }
  return points[0];
}
function routeLength(points) {
  let s = 0;
  for (let i = 1; i < points.length; i++) s += lenOf(sub(points[i], points[i - 1]));
  return s;
}
/** The P&ID's valves as short thick bodies on the route, labelled with their tags. */
function drawValves(v, valves, points, shown, units) {
  if (!valves?.length || points.length < 2) return;
  for (const valve of valves) {
    const c = valveAt(valve, points);
    // The leg it is on gives its direction.
    let dir = [1, 0, 0];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i], ab = sub(b, a), L = lenOf(ab);
      if (L <= 0) continue;
      const t = ((c[0] - a[0]) * ab[0] + (c[1] - a[1]) * ab[1] + (c[2] - a[2]) * ab[2]) / (L * L);
      const foot = a.map((x, k) => x + ab[k] * t);
      if (t >= -1e-6 && t <= 1 + 1e-6 && lenOf(sub(c, foot)) < 1e-6 * Math.max(1, L)) { dir = ab.map((x) => x / L); break; }
    }
    const half = Math.max(valve.length || 0, shown * 3) / 2;
    const meta = { title: `Valve ${valve.tag || ""}`.trim(), rows: [["From the P&ID", valve.class || ""], ["Spec part", valve.specPart || ""], ["Along the line", `${Math.round((valve.at ?? 0) * 100)}%`]] };
    if (valve.fits === false) meta.rows.push(["Note", "No straight pipe long enough here; it will not be placed"]);
    v.cylinder("route", c.map((x, k) => x - dir[k] * half), c.map((x, k) => x + dir[k] * half), shown * 2.2,
      valve.fits === false ? v.pal.fault : v.pal.highlight, meta, { emissive: true });
    v.label("route", c, valve.tag || "valve", "valve");
  }
}

// ------------------------------------------------------------ editing the proposed route
/**
 * Lets the user drag the legs between elbows of the proposed route. The legs at the two nozzles
 * stay put. Moves snap to whole inches (or 10 mm) and keep every leg square.
 *   route.edit = {
 *     planned:  the planner's points (for the nozzle directions),
 *     ends:     { from, to } equipment handles that own the nozzles (their own boxes are not clashes),
 *     clearance, nominal (pipe size as a number), flanged ({ from, to } booleans),
 *     onChange(points, report, { final }) — called while dragging and once on release
 *   }
 */
function editRoute(v, { route, extents, units, overall, tags }) {
  const pal = v.pal;
  const ed = route.edit;
  const metric = units === "mm";
  const snap = metric ? 10 : 1;
  const tol = metric ? 0.5 : 0.01;
  const od = route.pipeOD || pipeOD(route.size, units);
  const span = overall || lenOf(sub(route.points[route.points.length - 1], route.points[0])) * 2;
  const shown = Math.max(od, span / 150);
  const planned = ed.planned || route.points;
  const dirs = { startDir: legDir(planned, 0, tol), endDir: legDir([...planned].reverse(), 0, tol) };
  const nominal = ed.nominal || 0;
  const opts = {
    boxes: [
      ...(extents?.items || []).map((it) => ({ ...it, title: it.type === "Equipment" ? (tags.get(it.handle) || "equipment") : /curve|beam|member|steel|struct|column|imp/i.test(it.type) ? "steel" : it.type === "Pipe" ? "a pipe" : it.type })),
      // A no-piping box needs no clearance around it, only room for the pipe itself.
      ...(extents?.zones || []).filter((z) => z.kind === "keepout")
        .map((z, i) => ({ min: z.min, max: z.max, handle: `zone-${i}`, title: `no-piping box '${z.name}'`, grow: od / 2 })),
    ],
    grow: od / 2 + (ed.clearance ?? (metric ? 50 : 2)),
    ends: ed.ends || {},
    ...dirs,
    // A long-radius elbow takes 1.5 x nominal size from its corner; a flange adds about one nominal size.
    minInner: 3 * nominal,
    minEnd: 1.5 * nominal + (ed.flanged ? nominal : 0),
    units, tol,
  };
  let points = route.points.map((p) => p.slice());
  let report = checkRoute(points, opts);
  let hover = -1;
  let drag = null;          // { base, leg, axis, start:[x,y], grab:[x,y,z], delta }

  let legMeshes = [];
  function draw() {
    v.clearLayer("route");
    legMeshes = [];
    const movable = new Set(movableLegs(points));
    const meta = {
      title: "Proposed route (editable)",
      rows: [["Length", `${Math.round(report.length * 100) / 100} ${units}`], ["Elbows", report.elbows],
        ["Pipe OD", `${Math.round(od * 1000) / 1000} ${units}${shown > od ? " (drawn thicker to stand out)" : ""}`]],
    };
    for (let i = 1; i < points.length; i++) {
      const leg = i - 1;
      const bad = report.legs[leg]?.clash.length > 0;
      const color = drag?.leg === leg || (!drag && hover === leg) ? pal.highlight : bad ? pal.fault : pal.accent;
      const m = v.cylinder("route", points[i - 1], points[i], movable.has(leg) ? shown * 1.15 : shown, color,
        { ...meta, rows: [...meta.rows, ["Leg", `${leg + 1} of ${points.length - 1}${movable.has(leg) ? "" : " (fixed at the nozzle)"}`], ["Runs into", report.legs[leg]?.clash.join(", ")]] },
        { emissive: true });
      if (m) { m.userData.leg = leg; if (movable.has(leg)) legMeshes.push(m); }
    }
    for (let i = 1; i < points.length - 1; i++) v.sphere("route", points[i], shown * 1.15, pal.accent, meta, { emissive: true });
    v.label("route", points[0], route.fromLabel || "A", "end");
    v.label("route", points[points.length - 1], route.toLabel || "B", "end");
    drawValves(v, route.valves, points, shown, units);
    if (drag && drag.axis != null && drag.delta) {
      const a = points.findIndex((p, i) => i < points.length - 1 && legAxis(p, points[i + 1], tol) === drag.legAxis &&
        Math.abs(p[drag.axis] - (drag.base[drag.leg][drag.axis] + drag.delta)) < tol);
      const at = a >= 0 ? points[a].map((x, k) => (x + points[a + 1][k]) / 2) : drag.grab;
      const d = Math.round(drag.delta * 100) / 100;
      v.label("route", at, `${AXIS_NAMES[drag.axis]} ${d > 0 ? "+" : ""}${d} ${units}`, "drag");
    }
    v.render();
  }

  function legUnder(e) {
    // Only the route's own legs: faded steel or equipment in front must not hide them.
    const hit = v.hitAt(e, legMeshes);
    const leg = hit?.object?.userData?.leg;
    return leg != null && movableLegs(points).includes(leg) ? { leg, point: [hit.point.x, hit.point.y, hit.point.z] } : null;
  }

  v.setDragger({
    over(e) {
      const h = legUnder(e);
      const leg = h ? h.leg : -1;
      if (leg !== hover) { hover = leg; draw(); }
      return !!h;
    },
    grab(e) {
      const h = legUnder(e);
      if (!h) return false;
      const a = legAxis(points[h.leg], points[h.leg + 1], tol);
      drag = { base: points.map((p) => p.slice()), leg: h.leg, legAxis: a, start: [e.clientX, e.clientY], grab: h.point, axis: null, delta: 0 };
      draw();
      return true;
    },
    move(e) {
      const dx = e.clientX - drag.start[0], dy = e.clientY - drag.start[1];
      if (drag.axis == null) {
        if (Math.hypot(dx, dy) < 6) return;
        // Move along whichever of the two cross axes best follows the mouse on screen.
        const g0 = v.toScreen(drag.grab);
        let best = -1, score = 0;
        for (let k = 0; k < 3; k++) {
          if (k === drag.legAxis) continue;
          const q = drag.grab.slice(); q[k] += shown * 10;
          const s = v.toScreen(q);
          const sx = s[0] - g0[0], sy = s[1] - g0[1], sl = Math.hypot(sx, sy);
          if (sl < 2) continue;
          const sc = Math.abs((sx * dx + sy * dy) / (sl * Math.hypot(dx, dy)));
          if (sc > score) { score = sc; best = k; }
        }
        if (best < 0) return;
        drag.axis = best;
      }
      // Closest point on the line through the grab point along the axis to the mouse ray.
      const r = v.rayAt(e);
      const o = [r.origin.x, r.origin.y, r.origin.z], d = [r.direction.x, r.direction.y, r.direction.z];
      const a = [0, 0, 0]; a[drag.axis] = 1;
      const w = sub(drag.grab, o);
      const b = dot(a, d), den = 1 - b * b;
      if (den < 1e-6) return;
      const t = (b * dot(d, w) - dot(a, w)) / den;
      const base = drag.base[drag.leg][drag.axis];
      const target = e.altKey ? base + t : Math.round((base + t) / snap) * snap;
      const delta = target - base;
      if (Math.abs(delta - drag.delta) < 1e-9) return;
      drag.delta = delta;
      points = Math.abs(delta) < tol ? drag.base.map((p) => p.slice()) : moveLeg(drag.base, drag.leg, drag.axis, delta, tol);
      report = checkRoute(points, opts);
      ed.onChange?.(points, report, { final: false });
      draw();
    },
    drop(cancel) {
      if (cancel) points = drag.base;
      const moved = !cancel && Math.abs(drag.delta) >= tol;
      drag = null;
      report = checkRoute(points, opts);
      draw();
      if (moved || cancel) ed.onChange?.(points, report, { final: true, cancelled: cancel });
    },
  });
  const nMovable = movableLegs(points).length;
  v.setHint(nMovable
    ? "Drag a green leg to move it (Alt: no snapping, Esc: cancel). Right-drag to pan, scroll to zoom, drag empty space to rotate."
    : "This route has no legs between two elbows to move. Drag to rotate, right-drag to pan, scroll to zoom.");
  ed.onChange?.(points, report, { final: true, initial: true });
  draw();
}

/** Reads what the model view needs from the bridge. Any part that fails is left out. */
export async function loadModelData(tool) {
  const [parts, extents, points] = await Promise.all([
    tool("p3d_model_list_parts", { includePorts: true, limit: 2000 }).catch(() => null),
    tool("p3d_model_extents", { limit: 5000 }).catch(() => null),
    tool("p3d_list_connection_points", { scope: "equipment", limit: 2000 }).catch(() => null),
  ]);
  if (!parts && !extents) throw new Error("Could not read the model. Is a Plant 3D model drawing open?");
  return { parts, extents, points, units: points?.units || "in" };
}
