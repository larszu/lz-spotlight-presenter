// Public HTTPS address via a Cloudflare quick tunnel (no account needed).
// Lets phones on mobile data or any other network reach this computer, and
// gives the browser remote the secure context it needs for motion sensors.
// cloudflared is downloaded once into the app's data folder.

const { spawn, execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

const BASE = "https://github.com/cloudflare/cloudflared/releases/latest/download/";
const FIRST_DELAY = 4000;
const MAX_DELAY = 60000;

function asset() {
  if (process.platform === "darwin") return process.arch === "arm64" ? "cloudflared-darwin-arm64.tgz" : "cloudflared-darwin-amd64.tgz";
  if (process.platform === "win32") return "cloudflared-windows-amd64.exe";
  return null;
}

async function ensureBinary(dir) {
  const exe = path.join(dir, process.platform === "win32" ? "cloudflared.exe" : "cloudflared");
  if (fs.existsSync(exe)) return exe;
  const name = asset();
  if (!name) throw new Error("Plattform ohne cloudflared");
  fs.mkdirSync(dir, { recursive: true });
  const res = await fetch(BASE + name);
  if (!res.ok) throw new Error(`Download fehlgeschlagen (${res.status})`);
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  if (name.endsWith(".tgz")) {
    await new Promise((ok, fail) => execFile("tar", ["-xzf", file, "-C", dir], (e) => (e ? fail(e) : ok())));
    fs.rmSync(file);
  } else {
    fs.renameSync(file, exe);
  }
  fs.chmodSync(exe, 0o755);
  return exe;
}

// Cloudflare answers 429 when quick tunnels are requested too fast, so a fixed
// 5 s retry keeps walking into the same limit. Back off instead, up to a minute.
function nextDelay(delay) {
  return Math.min(Math.round(delay * 2), MAX_DELAY);
}

// Keeps a tunnel running and reports { status, url, error } changes.
function startTunnel({ dir, port, onChange }) {
  let proc = null;
  let stopped = false;
  let retry = null;
  let delay = FIRST_DELAY;
  let gen = 1;

  const schedule = (ms, g) => {
    clearTimeout(retry);
    retry = setTimeout(() => run(g), ms);
  };

  const run = async (g) => {
    if (stopped || g !== gen) return;
    onChange({ status: "starting" });
    let exe;
    try {
      exe = await ensureBinary(dir);
    } catch (err) {
      if (stopped || g !== gen) return;
      onChange({ status: "error", error: err.message });
      schedule(delay, g);
      delay = nextDelay(delay);
      return;
    }
    if (stopped || g !== gen) return;
    const p = spawn(exe, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], { windowsHide: true });
    proc = p;
    let online = false;
    let why = "";
    const scan = (chunk) => {
      if (g !== gen) return;
      const text = String(chunk);
      if (!online) {
        const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
        if (m) {
          online = true;
          delay = FIRST_DELAY;
          onChange({ status: "online", url: m[0], error: null });
          return;
        }
      }
      // Keep the reason cloudflared gave instead of a generic "disconnected".
      if (/status 429|Tunnelstore request failed/.test(text)) why = "Cloudflare begrenzt neue Tunnel (429) – neuer Versuch";
      else if (/quick tunnel provisioning failed/.test(text)) why = "Cloudflare hat den Tunnel abgelehnt – neuer Versuch";
      else if (/failed to (request|serve) quick Tunnel|Unable to reach the origin/i.test(text)) why = "Cloudflare konnte den Tunnel nicht anlegen – neuer Versuch";
    };
    p.stdout.on("data", scan);
    p.stderr.on("data", scan);
    const failed = (reason) => {
      if (proc === p) proc = null;
      if (stopped || g !== gen) return;
      onChange({ status: "error", error: reason });
      schedule(delay, g);
      delay = nextDelay(delay);
    };
    p.on("error", (err) => failed(`cloudflared startet nicht: ${err.message}`));
    p.on("exit", () => failed(why || "Tunnel getrennt – neuer Versuch …"));
  };

  run(gen);

  return {
    stop() {
      stopped = true;
      clearTimeout(retry);
      const p = proc;
      proc = null;
      if (p) p.kill();
    },
    // Clean restart: a new generation silences the previous process' handlers.
    restart() {
      if (stopped) return;
      clearTimeout(retry);
      delay = FIRST_DELAY;
      gen++;
      const p = proc;
      proc = null;
      if (p) p.kill();
      setTimeout(() => run(gen), 1200);
    }
  };
}

module.exports = { startTunnel, nextDelay, FIRST_DELAY, MAX_DELAY };
