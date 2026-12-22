// Update test with real installers: installs one version, updates it from
// inside the running app and checks that the settings survive.
//
//   node e2e/update.js --old <installer> --new <installer> [--published <installer>]
//
// GitHub is replaced by a local server. The app itself has no switch for that:
// the test starts it with the Node inspector and swaps fetch before main.js runs.
//
// It installs for real, so it only runs on a CI machine.

const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { parseArgs } = require("node:util");
const { WebSocket } = require("ws");

const NAME = "LZ Spotlight Presenter";
const API = "https://api.github.com/repos/larszu/lz-spotlight-presenter/releases/latest";
const RELEASES = "https://github.com/larszu/lz-spotlight-presenter/releases/";
const MAC = process.platform === "darwin";
const APP_PORT = 8787;
const MAIN_PORT = 9339;
const PAGE_PORT = 9340;

const { values: args } = parseArgs({
  options: { old: { type: "string" }, new: { type: "string" }, published: { type: "string" } }
});

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const step = (text) => console.log(`\n== ${text}`);

async function until(what, fn, ms = 60000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = err.message;
    }
    await sleep(200);
  }
  throw new Error(`Timeout: ${what} (last: ${JSON.stringify(last)})`);
}

function run(cmd, argv) {
  const r = spawnSync(cmd, argv, { encoding: "utf8", timeout: 300000 });
  if (r.error) throw r.error;
  assert.strictEqual(r.status, 0, `${cmd} ${argv.join(" ")}: ${r.stdout}${r.stderr}`);
  return r.stdout;
}

const versionOf = (file) => /(\d+\.\d+\.\d+)/.exec(path.basename(file))[1];

// ---- the two systems ------------------------------------------------------

const userData = MAC
  ? path.join(os.homedir(), "Library/Application Support", NAME)
  : path.join(process.env.APPDATA || "", NAME);
const updates = path.join(userData, "updates");
const configFile = path.join(userData, "config.json");
const readConfig = () => JSON.parse(fs.readFileSync(configFile, "utf8"));

const mac = {
  exe: `/Applications/${NAME}.app/Contents/MacOS/${NAME}`,
  volume: (version) => fs.readdirSync("/Volumes").find((v) => v.startsWith(NAME) && v.includes(version)),
  // What the user does by hand: drag the app over the installed one, eject.
  copyFrom(volume) {
    const app = `/Applications/${NAME}.app`;
    fs.rmSync(app, { recursive: true, force: true });
    run("ditto", [`/Volumes/${volume}/${NAME}.app`, app]);
    run("hdiutil", ["detach", `/Volumes/${volume}`, "-force"]);
  },
  async install(file) {
    run("hdiutil", ["attach", "-nobrowse", file]);
    this.copyFrom(await until("disk image", () => this.volume(versionOf(file))));
  },
  async finish(version) {
    this.copyFrom(await until("disk image opened by the app", () => this.volume(version)));
  },
  installed() {
    return [run("defaults", ["read", `/Applications/${NAME}.app/Contents/Info`, "CFBundleShortVersionString"]).trim()];
  }
};

// Every entry in "Apps & features"; an update must not leave a second one.
function winEntries() {
  const script = `
    $keys = 'HKCU:\\Software', 'HKLM:\\Software', 'HKLM:\\Software\\WOW6432Node' | ForEach-Object { "$_\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*" }
    ConvertTo-Json -Compress @(Get-ItemProperty $keys -ErrorAction SilentlyContinue |
      Where-Object { $_.DisplayName -like '${NAME}*' } |
      ForEach-Object { @{ version = $_.DisplayVersion; icon = $_.DisplayIcon } })`;
  return JSON.parse(run("powershell", ["-NoProfile", "-Command", script]));
}

const win = {
  // Where the installer says it put the program.
  get exe() {
    return winEntries()[0].icon.replace(/,\d+$/, "").replace(/^"|"$/g, "");
  },
  async install(file) {
    run(file, ["/S", "/currentuser"]);
    await until("installed program", () => fs.existsSync(this.exe));
  },
  // The app has opened the setup window. Clicking through it is left out:
  // close it and run the same downloaded file silently.
  async finish(version, file) {
    const image = path.basename(file);
    await until("setup opened by the app", () => run("tasklist", ["/fo", "csv", "/fi", `IMAGENAME eq ${image}`]).includes(image));
    run("taskkill", ["/f", "/t", "/im", image]);
    await sleep(2000);
    await this.install(file);
  },
  installed: () => winEntries().map((e) => e.version)
};

const system = MAC ? mac : win;

// ---- GitHub replacement ---------------------------------------------------

function startGitHub(file) {
  const version = versionOf(file);
  const name = path.basename(file).replace(/ /g, "."); // as GitHub does
  const url = `${RELEASES}download/v${version}/${name}`;
  const data = fs.readFileSync(file);
  const release = {
    tag_name: `v${version}`,
    draft: false,
    prerelease: false,
    published_at: "2026-12-22T12:00:00Z",
    html_url: `${RELEASES}tag/v${version}`,
    body: "* Testfassung",
    assets: [{ name, size: data.length, digest: `sha256:${crypto.createHash("sha256").update(data).digest("hex")}`, browser_download_url: url }]
  };
  const gh = { version, name, url, mode: "good", asked: [] };
  gh.server = http.createServer(async (req, res) => {
    gh.asked.push(req.url);
    if (req.url === "/latest") return res.setHeader("content-type", "application/json").end(JSON.stringify(release));
    if (gh.mode === "damaged") {
      const bad = Buffer.from(data);
      bad[bad.length >> 1] ^= 0xff;
      return res.end(bad);
    }
    if (gh.mode === "good") return res.end(data);
    // stuck: half the file, then nothing until the client hangs up
    res.write(data.subarray(0, data.length >> 1));
  });
  return new Promise((ok) => gh.server.listen(0, "127.0.0.1", () => ok(Object.assign(gh, { port: gh.server.address().port }))));
}

// ---- the running app ------------------------------------------------------

async function inspect(port, pick) {
  const target = await until(`debugger on port ${port}`, async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.find(pick);
  });
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => ws.once("open", ok).once("error", fail));
  const open = new Map();
  let paused;
  const onPaused = new Promise((ok) => (paused = ok));
  let id = 0;
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw);
    if (msg.method === "Debugger.paused") paused();
    if (open.has(msg.id)) open.get(msg.id)(msg);
    open.delete(msg.id);
  });
  ws.on("error", () => {});
  ws.on("close", () => open.forEach((answer) => answer({ error: { message: "connection closed" } })));
  const send = (method, params = {}) =>
    new Promise((ok, fail) => {
      open.set(++id, (msg) => (msg.error ? fail(new Error(msg.error.message)) : ok(msg.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  return { send, evaluate, onPaused, close: () => ws.terminate() };
}

// Runs in the main process before main.js.
function swapFetch(urls) {
  const real = globalThis.fetch;
  globalThis.fetch = (url, opt) =>
    urls[url] ? real(urls[url], opt) : Promise.reject(new Error(`unexpected request: ${url}`));
}

async function startApp(gh) {
  const child = spawn(system.exe, [`--inspect-brk=127.0.0.1:${MAIN_PORT}`, `--remote-debugging-port=${PAGE_PORT}`], { stdio: "inherit" });
  const exited = new Promise((ok) => child.once("exit", ok));
  const main = await inspect(MAIN_PORT, () => true);
  await main.send("Runtime.enable");
  await main.send("Debugger.enable");
  await main.send("Runtime.runIfWaitingForDebugger");
  await main.onPaused;
  const base = `http://127.0.0.1:${gh.port}`;
  await main.evaluate(`(${swapFetch})(${JSON.stringify({ [API]: `${base}/latest`, [gh.url]: `${base}/file` })});true`);
  await main.send("Debugger.disable");
  main.close(); // an attached debugger keeps the process from quitting

  const page = await inspect(PAGE_PORT, (t) => t.type === "page" && t.url.endsWith("control.html"));
  const app = {
    text: () => page.evaluate(`document.getElementById("uText").textContent`),
    shown: (id) => page.evaluate(`!document.getElementById("${id}").hidden`),
    enabled: (id) => page.evaluate(`!document.getElementById("${id}").hidden && !document.getElementById("${id}").disabled`),
    async click(id) {
      await until(`button ${id}`, () => app.enabled(id));
      await page.evaluate(`document.getElementById("${id}").click()`);
    },
    says: (re) => until(`text ${re}`, async () => re.test(await app.text()) || Promise.reject(new Error(await app.text())), 120000),
    async exits() {
      const done = await Promise.race([exited.then(() => true), sleep(60000)]);
      assert.ok(done, "the app did not quit");
      page.close();
    },
    async quit() {
      await page.evaluate("window.close()").catch(() => {});
      await app.exits();
    }
  };
  await until("version text", () => app.text());
  return app;
}

function connectPhone(token) {
  const ws = new WebSocket(`ws://127.0.0.1:${APP_PORT}`);
  return new Promise((ok, fail) => {
    ws.once("error", fail);
    ws.once("open", () => ws.send(JSON.stringify({ type: "hello", token, device: "Testhandy" })));
    ws.once("message", (raw) => (JSON.parse(raw).type === "welcome" ? ok(ws) : fail(new Error(String(raw)))));
  });
}

// ---- the test -------------------------------------------------------------

async function main() {
  assert.ok(process.env.CI, "This test installs the app and replaces its settings. It only runs with CI=1 on a CI machine.");
  assert.ok(MAC || process.platform === "win32", "macOS and Windows only");
  assert.ok(args.old && args.new, "--old and --new are required");
  const oldVersion = versionOf(args.old);
  const gh = await startGitHub(path.resolve(args.new));

  // Values that no default could produce. "lan" keeps the tunnel off.
  const settings = { token: "424242", secret: "e2e-secret-that-must-survive", displayId: 987654321, qrMode: "lan" };
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify(settings));
  const keptSettings = () => {
    const now = readConfig();
    for (const [k, v] of Object.entries(settings)) assert.strictEqual(now[k], v, `setting ${k}`);
  };

  if (args.published) {
    step(`Install the published version ${versionOf(args.published)}`);
    await system.install(path.resolve(args.published));
    assert.deepStrictEqual(system.installed(), [versionOf(args.published)]);
  }

  step(`Install ${oldVersion}${args.published ? " over it" : ""}`);
  await system.install(path.resolve(args.old));
  assert.deepStrictEqual(system.installed(), [oldVersion]);

  step("Check: offered, but nothing downloaded");
  let app = await startApp(gh);
  await app.says(new RegExp(`Version ${gh.version.replaceAll(".", "\\.")} vom 22\\.12\\.2026, \\d+ MB ist verfügbar\\. Installiert ist ${oldVersion.replaceAll(".", "\\.")}\\.`));
  assert.deepStrictEqual(gh.asked, ["/latest"]);
  assert.ok(!fs.existsSync(updates));

  step("Cancel at half: nothing left behind");
  gh.mode = "stuck";
  await app.click("uLoad");
  await app.says(/wird geladen: (49|50) %/);
  assert.ok(fs.existsSync(updates));
  await app.click("uCancel");
  await app.says(/ist verfügbar/);
  assert.ok(!fs.existsSync(updates));

  step("Damaged file: rejected and deleted");
  gh.mode = "damaged";
  await app.click("uLoad");
  await app.says(/Prüfsumme stimmt nicht/);
  assert.ok(!fs.existsSync(updates));
  assert.ok(!(await app.shown("uInstall")));

  step("Download");
  gh.mode = "good";
  await app.click("uLoad");
  await app.says(/ist geladen und geprüft/);

  step("Locked while a phone is connected");
  const phone = await connectPhone(settings.token);
  await until("install locked", async () => (await app.shown("uInstall")) && !(await app.enabled("uInstall")));
  phone.close();

  step("Install");
  await app.click("uInstall");
  await app.exits();
  await system.finish(gh.version, path.join(updates, gh.name));
  assert.deepStrictEqual(system.installed(), [gh.version]);
  keptSettings();

  step("New version starts, settings kept, download cleaned up");
  app = await startApp(gh);
  await app.says(new RegExp(`^Version ${gh.version.replaceAll(".", "\\.")} ist aktuell\\.$`));
  assert.ok(!fs.existsSync(updates));
  keptSettings();
  await app.quit();

  step("Without internet: quiet at start, clear message on request");
  gh.server.closeAllConnections();
  await new Promise((ok) => gh.server.close(ok));
  app = await startApp(gh);
  await sleep(8000); // the check at start runs after 5 s
  assert.strictEqual(await app.text(), `Version ${gh.version}`);
  await app.click("uCheck");
  await app.says(/keine Verbindung zu GitHub/);
  await app.quit();
  keptSettings();

  console.log(`\nUpdate ${oldVersion} -> ${gh.version} on ${process.platform}: ok`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
