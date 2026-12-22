// Updates in three steps the user triggers one by one: check, download,
// install. Nothing is downloaded or installed without a click.
//
// The file is checked against the size and SHA-256 that GitHub lists for the
// release. That catches broken and incomplete downloads. It does not replace a
// signature: whoever could change the release could change the checksum too.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const REPO = "larszu/lz-spotlight-presenter";
const LATEST = `https://api.github.com/repos/${REPO}/releases/latest`; // never drafts or pre-releases
const FILES = `https://github.com/${REPO}/releases/download/`;
const PAGES = `https://github.com/${REPO}/releases/`;
const CHECK_TIMEOUT = 15000;
const STALL_TIMEOUT = 60000;

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v));
  return m ? m.slice(1).map(Number) : null;
}

function isNewer(candidate, current) {
  const a = parseVersion(candidate), b = parseVersion(current);
  if (!a || !b) return false;
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] > b[i];
}

// The installer for this computer, or null if it cannot be verified.
function pickFile(assets, platform) {
  const wanted = { darwin: /-universal\.dmg$/, win32: /Setup.*\.exe$/ }[platform];
  const a = wanted && (assets || []).find((x) => wanted.test(x.name));
  const sha256 = a && /^sha256:([0-9a-f]{64})$/.exec(a.digest || "")?.[1];
  if (!sha256 || !(a.size > 0) || !String(a.browser_download_url).startsWith(FILES)) return null;
  return { name: path.basename(a.name), size: a.size, sha256, url: a.browser_download_url };
}

// GitHub's generated notes as plain text.
function notesText(body) {
  return String(body || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^\*\*Full Changelog\*\*.*$/gm, "")
    .replace(/ by @\S+ in https:\/\/\S+$/gm, "")
    .replace(/^#+ */gm, "")
    .replace(/^\* /gm, "• ")
    .replace(/\r/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 2000);
}

// The offer for this computer, or null if the release is not newer.
function readRelease(release, current, platform) {
  if (!release || release.draft || release.prerelease || !isNewer(release.tag_name, current)) return null;
  const page = String(release.html_url || "");
  return {
    version: release.tag_name.replace(/^v/, ""),
    date: String(release.published_at || "").slice(0, 10),
    notes: notesText(release.body),
    page: page.startsWith(PAGES) ? page : PAGES,
    file: pickFile(release.assets, platform)
  };
}

function hashFile(file) {
  return new Promise((ok, fail) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file).on("error", fail).on("data", (d) => hash.update(d)).on("end", () => ok(hash.digest("hex")));
  });
}

// status: idle, checking, current, available, downloading, ready, error
function createUpdater({ version, platform, dir, onChange, request = fetch }) {
  let state = { status: "idle" };
  let offer = null;
  let abort = null;
  const target = () => path.join(dir, offer.file.name);
  const set = (next) => {
    state = next;
    onChange();
  };
  const clean = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {} // Windows: the installer that started this version may still run
  };
  clean();

  return {
    get state() {
      return { ...state, offer };
    },

    // silent: the check at start; no internet is not worth a message then.
    async check({ silent = false } = {}) {
      if (["checking", "downloading", "ready"].includes(state.status)) return;
      set({ status: "checking" });
      try {
        const res = await request(LATEST, {
          headers: { accept: "application/vnd.github+json" },
          signal: AbortSignal.timeout(CHECK_TIMEOUT)
        });
        if (!res.ok) throw new Error(`GitHub antwortet mit ${res.status}`);
        offer = readRelease(await res.json(), version, platform);
        set({ status: offer ? "available" : "current" });
      } catch (err) {
        offer = null;
        const reason = /^GitHub/.test(err.message) ? err.message : "keine Verbindung zu GitHub";
        set(silent ? { status: "idle" } : { status: "error", error: `Suche fehlgeschlagen: ${reason}.` });
      }
    },

    async download() {
      if (!offer?.file || !["available", "error"].includes(state.status)) return;
      const { size, sha256, url } = offer.file;
      const part = `${target()}.part`;
      const ctl = (abort = new AbortController());
      let out = null;
      let stall = null;
      const alive = () => {
        clearTimeout(stall);
        stall = setTimeout(() => ctl.abort(new Error("keine Daten mehr")), STALL_TIMEOUT);
      };
      set({ status: "downloading", percent: 0 });
      try {
        fs.mkdirSync(dir, { recursive: true });
        out = fs.openSync(part, "w");
        alive();
        const res = await request(url, { signal: ctl.signal });
        if (!res.ok) throw new Error(`GitHub antwortet mit ${res.status}`);
        const hash = crypto.createHash("sha256");
        let done = 0;
        for await (const chunk of res.body) {
          ctl.signal.throwIfAborted();
          alive();
          done += chunk.length;
          if (done > size) throw new Error("die Datei ist größer als angegeben");
          fs.writeSync(out, chunk);
          hash.update(chunk);
          const percent = Math.floor((done / size) * 100);
          if (percent !== state.percent) set({ status: "downloading", percent });
        }
        ctl.signal.throwIfAborted();
        if (done !== size) throw new Error("die Datei ist unvollständig");
        if (hash.digest("hex") !== sha256) throw new Error("die Prüfsumme stimmt nicht");
        fs.closeSync(out);
        out = null;
        fs.renameSync(part, target());
        set({ status: "ready" });
      } catch (err) {
        if (out !== null) fs.closeSync(out);
        clean();
        if (ctl.cancelled) set({ status: "available" });
        else set({ status: "error", error: `Download verworfen: ${(ctl.signal.aborted && ctl.signal.reason?.message) || err.message}.` });
      } finally {
        clearTimeout(stall);
        abort = null;
      }
    },

    cancel() {
      if (!abort) return;
      abort.cancelled = true;
      abort.abort();
    },

    fail(error) {
      set({ status: "error", error });
    },

    // Path of the installer, checked again right before it is opened.
    async installer() {
      if (state.status !== "ready") return null;
      const good = await hashFile(target()).then((h) => h === offer.file.sha256, () => false);
      if (good) return target();
      clean();
      set({ status: "error", error: "Die geladene Datei wurde verändert und ist gelöscht." });
      return null;
    }
  };
}

module.exports = { createUpdater, isNewer, pickFile, notesText, readRelease };
