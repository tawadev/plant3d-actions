// Where the pages find the local server ("connector").
//
// Served by the local server itself (http://127.0.0.1:8787/...): API calls stay same-origin.
// Served from a hosted website: API calls go to the Plant3DMcpBridge plugin inside the visitor's
// own Plant 3D (http://127.0.0.1:8788), so the page drives that person's Plant 3D. Nothing about
// their drawing passes through the website.
//
// Import this module before any other page module: it routes every fetch("/api/...") call.

const LOCAL_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
const site = window.P3D_SITE || {}; // set by site-config.js in the hosted build

export const HOSTED = location.protocol !== "file:" && !LOCAL_HOSTS.includes(location.hostname);
export const CONNECTOR = HOSTED ? readConnector() : "";

function readConnector() {
  let url = site.connector || "http://127.0.0.1:8788";
  try { url = localStorage.getItem("p3d.connector") || url; } catch {}
  return url.replace(/\/+$/, "");
}

const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init) =>
  typeof input === "string" && input.startsWith("/api/") ? nativeFetch(CONNECTOR + input, init) : nativeFetch(input, init);

// Hosted only: hide the chat link and, until the connector answers, show how to set it up.
export async function waitForConnector() {
  if (!HOSTED) return;
  for (const a of document.querySelectorAll("#chatlink")) a.hidden = true;
  if (await reachable()) return;

  const panel = document.createElement("section");
  panel.className = "setup";
  const dl = site.downloadUrl
    ? `<a href="${attr(site.downloadUrl)}" target="_blank" rel="noopener">download page</a>`
    : "download page";
  panel.innerHTML = `
    <h2>Connect this page to Plant 3D on your PC</h2>
    <p>This website drives the AutoCAD Plant 3D running on <strong>your own computer</strong>. Your drawings never leave your PC. One-time setup:</p>
    <ol>
      <li>From the ${dl}, get the <strong>Plant3DMcpBridge</strong> plugin and load it in Plant 3D 2025 or newer: <code>NETLOAD</code> the DLL, or copy the autoload bundle so it loads every time.</li>
      <li>Open a project drawing. The Plant 3D command line should say <em>website access on http://127.0.0.1:8788</em>. Type <code>P3DMCPWEB</code> to check.</li>
      <li>Use <strong>Chrome or Edge</strong>. When the browser asks whether this site may access apps or devices on your local network or this device, choose <strong>Allow</strong>.</li>
    </ol>
    <p class="meta" id="setupstate">Looking for Plant 3D at <code>${esc(CONNECTOR)}</code>…</p>
    <details><summary>Plant 3D on another port?</summary>
      <label class="field">Plugin address<input id="connurl" value="${attr(CONNECTOR)}"></label>
      <button type="button" id="connsave">Save and retry</button>
    </details>`;
  document.querySelector(".page")?.prepend(panel);
  for (const s of document.querySelectorAll(".page > .wrap")) s.hidden = true;
  panel.querySelector("#connsave").onclick = () => {
    try { localStorage.setItem("p3d.connector", panel.querySelector("#connurl").value.trim()); } catch {}
    location.reload();
  };

  const state = panel.querySelector("#setupstate");
  let tries = 0;
  while (!(await reachable())) {
    tries++;
    state.textContent = `Plant 3D not found at ${CONNECTOR} (checked ${tries} time${tries > 1 ? "s" : ""}). Retrying every 5 seconds…`;
    await new Promise((r) => setTimeout(r, 5000));
  }
  panel.remove();
  for (const s of document.querySelectorAll(".page > .wrap")) s.hidden = false;
}

async function reachable() {
  try {
    const r = await nativeFetch(CONNECTOR + "/api/config", { cache: "no-store" });
    return r.ok;
  } catch {
    return false;
  }
}

function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]); }
const attr = esc;
