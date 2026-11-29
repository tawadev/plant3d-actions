// Live Plant 3D session indicator, shared by the chat and Actions pages.
import { HOSTED } from "./api.js";
export function startLive(el, isIdle = () => true) {
  async function refresh() {
    try {
      const s = await fetch("/api/status").then((r) => r.json());
      if (!s.connected) {
        el.className = "live off";
        el.textContent = "Plant 3D: not connected";
        el.title = s.error;
      } else {
        const drawing = (s.activeDrawing || "no drawing open").split(/[\\/]/).pop();
        el.className = "live " + (s.commandActive ? "busy" : "on");
        el.textContent = `Plant 3D: ${drawing}${s.commandActive ? " (command running)" : ""}`;
        el.title = [s.project && `Project: ${s.project}`, s.activeDrawing, s.product].filter(Boolean).join("\n");
      }
    } catch {
      el.className = "live off";
      el.textContent = HOSTED ? "Plant 3D not connected" : "Chat server stopped";
    }
  }
  refresh();
  setInterval(() => { if (!document.hidden && isIdle()) refresh(); }, 15000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  return refresh;
}
