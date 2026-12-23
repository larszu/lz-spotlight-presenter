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
const RESTART_DELAY = 1200;
const PROBE_TRIES = 5;
const PROBE_PAUSE = 5000;
const PROBE_TIMEOUT = 5000;

function asset() {
  if (process.platform === "darwin") return process.arch === "arm64" ? "cloudflared-darwin-arm64.tgz" : "cloudflared-darwin-amd64.tgz";
  if (process.platform === "win32") return "cloudflared-windows-amd64.exe";
  return null;
}

// One download at a time, also when the tunnel is restarted meanwhile.
let download = null;
function ensureBinary(dir) {
  download ??= fetchBinary(dir).finally(() => (download = null));
  return download;
}

async function fetchBinary(dir) {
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

// The public address in cloudflared's output. Its error messages mention
// api.trycloudflare.com, which is the service and never a tunnel.
function tunnelUrl(text) {
  const m = text.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/);
  return m ? m[0] : null;
}

// The reason cloudflared gave, instead of a generic "disconnected".
function failureReason(text) {
  if (/status 429|Tunnelstore request failed/.test(text)) return "Cloudflare begrenzt neue Tunnel (429) – neuer Versuch";
  if (/quick tunnel provisioning failed/.test(text)) return "Cloudflare hat den Tunnel abgelehnt – neuer Versuch";
  if (/failed to request quick Tunnel/i.test(text)) return "Cloudflare nicht erreichbar – neuer Versuch";
  if (/failed to serve quick Tunnel/i.test(text)) return "Cloudflare konnte den Tunnel nicht bereitstellen – neuer Versuch";
  if (/Unable to reach the origin/i.test(text)) return "Cloudflare erreicht den lokalen Server nicht – neuer Versuch";
  return "Tunnel getrennt – neuer Versuch";
}

// Does the public address still lead to this app? The local server answers
// "/" with 200; Cloudflare answers 5xx once the tunnel is gone.
async function reachable(url) {
  try {
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(PROBE_TIMEOUT) });
    return res.ok;
  } catch {
    return false;
  }
}

// Keeps a tunnel running and reports { status, url, error } changes.
// The last three options are replaced in tests.
function startTunnel({ dir, port, onChange, getBinary = ensureBinary, spawnProcess = spawn, probe = reachable }) {
  let proc = null;
  let stopped = false;
  let timer = null; // the next start, a retry or a restart
  let delay = FIRST_DELAY;
  let gen = 1; // a new generation silences everything the old process still reports
  let url = null;
  let probing = false;

  const schedule = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(run, ms);
  };

  const retry = (error) => {
    url = null;
    onChange({ status: "error", error });
    schedule(delay);
    delay = nextDelay(delay);
  };

  async function run() {
    const g = gen;
    const stale = () => stopped || g !== gen;
    if (stale()) return;
    onChange({ status: "starting" });
    let exe;
    try {
      exe = await getBinary(dir);
    } catch (err) {
      if (!stale()) retry(err.message);
      return;
    }
    if (stale()) return;
    const p = spawnProcess(exe, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], { windowsHide: true });
    proc = p;
    let output = ""; // until the address is known; it may arrive in pieces
    let ended = false;
    const scan = (chunk) => {
      if (stale() || url) return;
      output = (output + chunk).slice(-8000);
      url = tunnelUrl(output);
      if (!url) return;
      output = "";
      delay = FIRST_DELAY;
      onChange({ status: "online", url });
    };
    p.stdout.on("data", scan);
    p.stderr.on("data", scan);
    // "error" (cannot start) may or may not be followed by "exit".
    const end = (error) => {
      if (ended) return;
      ended = true;
      if (proc === p) proc = null;
      if (!stale()) retry(error);
    };
    p.on("error", (err) => end(`cloudflared startet nicht: ${err.message}`));
    // "close" comes after the last output, so the reason is complete.
    p.on("close", () => end(failureReason(output)));
  }

  const kill = () => {
    clearTimeout(timer);
    gen++;
    url = null;
    const p = proc;
    proc = null;
    if (p) p.kill();
  };

  const restart = () => {
    if (stopped) return;
    kill();
    delay = FIRST_DELAY;
    schedule(RESTART_DELAY);
  };

  run();

  return {
    stop() {
      stopped = true;
      kill();
    },
    restart,
    // Call after a network change or wake-up. cloudflared often reconnects by
    // itself and then keeps its address, so the phone stays paired. Only a
    // tunnel that stays unreachable is replaced (new address, new QR code).
    async recheck() {
      if (stopped || probing) return;
      if (!url) return restart();
      probing = true;
      const g = gen;
      try {
        for (let i = 0; i < PROBE_TRIES; i++) {
          await new Promise((r) => setTimeout(r, PROBE_PAUSE));
          if (stopped || g !== gen || !url) return;
          if (await probe(url)) return;
        }
        if (!stopped && g === gen) restart();
      } finally {
        probing = false;
      }
    }
  };
}

module.exports = { startTunnel, nextDelay, tunnelUrl, failureReason, FIRST_DELAY, MAX_DELAY };
