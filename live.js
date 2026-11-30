// Live Plant 3D session, shown in the header's title block (Project, Drawing, Plant 3D status).
import { HOSTED } from "./api.js";
export function startLive(el, isIdle = () => true) {
  const project = document.getElementById("tbProject");
  const drawing = document.getElementById("tbDrawing");
  const cells = (p, d, dTitle = "") => {
    if (project) { project.textContent = p || "–"; project.title = p || ""; }
    if (drawing) { drawing.textContent = d || "–"; drawing.title = dTitle; }
  };
  async function refresh() {
    try {
      const s = await fetch("/api/status").then((r) => r.json());
      if (!s.connected) {
        el.className = "live off";
        el.textContent = "Not connected";
        el.title = s.error || "";
        cells();
      } else {
        el.className = "live " + (s.commandActive ? "busy" : "on");
        el.textContent = s.commandActive ? "Command running" : "Connected";
        el.title = [s.product, s.acadVersion && `AutoCAD ${s.acadVersion}`].filter(Boolean).join("\n");
        cells(s.project, s.activeDrawing ? s.activeDrawing.split(/[\\/]/).pop() : "No drawing open", s.activeDrawing || "");
      }
    } catch {
      el.className = "live off";
      el.textContent = HOSTED ? "Not connected" : "Server stopped";
      el.title = HOSTED ? "The Plant3DMcpBridge plugin is not answering on this PC." : "The local web chat server is not running.";
      cells();
    }
  }
  refresh();
  setInterval(() => { if (!document.hidden && isIdle()) refresh(); }, 15000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  return refresh;
}
