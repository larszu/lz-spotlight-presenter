const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createUpdater, isNewer, pickFile, notesText, readRelease } = require("../src/update");

const BASE = "https://github.com/larszu/lz-spotlight-presenter/releases/";
const DATA = Buffer.from("installer ".repeat(5000));
const sha = (d) => "sha256:" + crypto.createHash("sha256").update(d).digest("hex");
const asset = (name, data = DATA) => ({ name, size: data.length, digest: sha(data), browser_download_url: `${BASE}download/v1.5.0/${name}` });
// Names as in the real releases.
const release = (over = {}) => ({
  tag_name: "v1.5.0",
  draft: false,
  prerelease: false,
  published_at: "2026-12-30T08:33:04Z",
  html_url: `${BASE}tag/v1.5.0`,
  body: "## What's Changed\n* Neues by @larszu in https://github.com/larszu/lz-spotlight-presenter/pull/1\n\n\n**Full Changelog**: https://github.com/x",
  assets: ["LZ.Spotlight.Presenter-1.5.0-arm64.dmg", "LZ.Spotlight.Presenter-1.5.0-universal.dmg", "LZ.Spotlight.Presenter-1.5.0.dmg", "LZ.Spotlight.Presenter.Setup.1.5.0.exe"].map((n) => asset(n)),
  ...over
});

function setup(t, { rel = release(), file = () => new Response(DATA), version = "1.4.1" } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lz-update-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "updates");
  const asked = [];
  const updater = createUpdater({
    version,
    platform: "darwin",
    dir,
    onChange: () => {},
    request: async (url, opt) => {
      asked.push(url);
      if (url.includes("api.github.com")) {
        if (rel instanceof Error) throw rel;
        return rel instanceof Response ? rel : Response.json(rel);
      }
      return file(opt);
    }
  });
  return { updater, dir, asked };
}

test("only a higher x.y.z version counts as newer", () => {
  assert.ok(isNewer("v1.10.0", "1.9.9"));
  assert.ok(isNewer("v2.0.0", "1.9.9"));
  assert.ok(!isNewer("v1.4.1", "1.4.1"));
  assert.ok(!isNewer("v1.4.0", "1.4.1"));
  assert.ok(!isNewer("v1.5.0-beta.1", "1.4.1"));
  assert.ok(!isNewer("latest", "1.4.1"));
});

test("each system gets its installer, only with checksum and from this repository", () => {
  const { assets } = release();
  assert.match(pickFile(assets, "darwin").name, /-universal\.dmg$/);
  assert.match(pickFile(assets, "win32").name, /Setup.*\.exe$/);
  assert.strictEqual(pickFile(assets, "linux"), null);
  const one = (over) => pickFile([{ ...asset("App-universal.dmg"), ...over }], "darwin");
  assert.ok(one({}));
  assert.strictEqual(one({ digest: null }), null);
  assert.strictEqual(one({ size: 0 }), null);
  assert.strictEqual(one({ browser_download_url: "https://example.org/App-universal.dmg" }), null);
});

test("drafts, pre-releases and old versions are not offered", () => {
  assert.strictEqual(readRelease(release({ draft: true }), "1.4.1", "darwin"), null);
  assert.strictEqual(readRelease(release({ prerelease: true }), "1.4.1", "darwin"), null);
  assert.strictEqual(readRelease(release(), "1.5.0", "darwin"), null);
  // Installer not uploaded yet: the version is shown, the release page is the way.
  const r = readRelease(release({ assets: [] }), "1.4.1", "darwin");
  assert.deepStrictEqual([r.version, r.date, r.file], ["1.5.0", "2026-12-30", null]);
});

test("release notes become plain text", () => {
  assert.strictEqual(notesText(release().body), "What's Changed\n• Neues");
});

test("check, download and install are separate steps", async (t) => {
  const { updater, dir, asked } = setup(t);
  assert.strictEqual(await updater.installer(), null);
  await updater.check();
  assert.strictEqual(updater.state.status, "available");
  assert.strictEqual(asked.length, 1, "a check must not download");
  await updater.download();
  assert.strictEqual(updater.state.status, "ready");
  const file = await updater.installer();
  assert.strictEqual(path.dirname(file), dir);
  assert.deepStrictEqual(fs.readFileSync(file), DATA);
});

test("wrong, short and long files are thrown away", async (t) => {
  const wrong = Buffer.from(DATA);
  wrong[0] ^= 1;
  for (const [data, reason] of [[wrong, /Prüfsumme/], [DATA.subarray(1), /unvollständig/], [Buffer.concat([DATA, DATA]), /größer/]]) {
    const { updater, dir } = setup(t, { file: () => new Response(data) });
    await updater.check();
    await updater.download();
    assert.strictEqual(updater.state.status, "error");
    assert.match(updater.state.error, reason);
    assert.ok(!fs.existsSync(dir));
    assert.strictEqual(await updater.installer(), null);
  }
});

test("a cancelled download leaves nothing behind and can be repeated", async (t) => {
  let hang = true;
  const { updater, dir } = setup(t, {
    file: ({ signal }) =>
      !hang
        ? new Response(DATA)
        : new Response(new ReadableStream({
            start(c) {
              c.enqueue(DATA.subarray(0, 100));
              signal.addEventListener("abort", () => c.error(signal.reason));
            }
          }))
  });
  await updater.check();
  const running = updater.download();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(fs.existsSync(dir));
  updater.cancel();
  await running;
  assert.strictEqual(updater.state.status, "available");
  assert.ok(!fs.existsSync(dir));
  hang = false;
  await updater.download();
  assert.strictEqual(updater.state.status, "ready");
});

test("a file changed after the download is not opened", async (t) => {
  const { updater, dir } = setup(t);
  await updater.check();
  await updater.download();
  fs.appendFileSync(path.join(dir, updater.state.offer.file.name), "x");
  assert.strictEqual(await updater.installer(), null);
  assert.strictEqual(updater.state.status, "error");
  assert.ok(!fs.existsSync(dir));
});

test("offline: silent at start, a clear message when asked", async (t) => {
  const { updater } = setup(t, { rel: new TypeError("fetch failed") });
  await updater.check({ silent: true });
  assert.strictEqual(updater.state.status, "idle");
  await updater.check();
  assert.match(updater.state.error, /keine Verbindung/);
  const limited = setup(t, { rel: new Response("", { status: 403 }) });
  await limited.updater.check();
  assert.match(limited.updater.state.error, /403/);
});

test("up to date", async (t) => {
  const { updater } = setup(t, { version: "1.5.0" });
  await updater.check();
  assert.strictEqual(updater.state.status, "current");
  await updater.download();
  assert.strictEqual(updater.state.status, "current");
});
