const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { startTunnel, nextDelay, tunnelUrl, failureReason, FIRST_DELAY, MAX_DELAY } = require("../src/tunnel");

const URL_A = "https://calm-river-one.trycloudflare.com";
const URL_B = "https://blue-field-two.trycloudflare.com";

// A tunnel without cloudflared: the test plays the processes and the clock.
async function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const procs = [];
  const states = [];
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const ctl = startTunnel({
    dir: "unused",
    port: 1,
    onChange: (s) => states.push(s),
    getBinary: async () => "cloudflared",
    spawnProcess: () => {
      const p = new EventEmitter();
      p.stdout = new EventEmitter();
      p.stderr = new EventEmitter();
      p.killed = false;
      p.kill = () => (p.killed = true);
      procs.push(p);
      return p;
    },
    ...options
  });
  await settle();
  return {
    ctl,
    procs,
    states,
    last: () => states[states.length - 1],
    settle,
    // In steps, so that timers started by a promise count too.
    async pass(ms) {
      for (let rest = ms; rest > 0; rest -= 100) {
        t.mock.timers.tick(Math.min(100, rest));
        await settle();
      }
    }
  };
}

test("retry delay doubles and stops at the cap", () => {
  assert.strictEqual(nextDelay(FIRST_DELAY), 8000);
  assert.strictEqual(nextDelay(8000), 16000);
  assert.strictEqual(nextDelay(16000), 32000);
  assert.strictEqual(nextDelay(32000), MAX_DELAY);
  assert.strictEqual(nextDelay(MAX_DELAY), MAX_DELAY);
});

test("the Cloudflare service address is not taken for a tunnel", () => {
  assert.strictEqual(tunnelUrl(`INF |  ${URL_A}  |`), URL_A);
  assert.strictEqual(tunnelUrl('failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: lookup failed'), null);
});

test("cloudflared's reason is shown", () => {
  assert.match(failureReason("quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed"), /429/);
  assert.match(failureReason("quick tunnel provisioning failed"), /abgelehnt/);
  assert.match(failureReason('failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel"'), /nicht erreichbar/);
  assert.match(failureReason("failed to serve quick Tunnel"), /nicht bereitstellen/);
  assert.match(failureReason("Unable to reach the origin"), /lokalen Server nicht/);
  assert.match(failureReason("Unable to reach the origin: status 429"), /429/);
  assert.match(failureReason(""), /getrennt/);
});

test("serve and origin errors reach the status callback and retry only once", async (t) => {
  const s = await setup(t);
  s.procs[0].stderr.emit("data", "failed to serve quick ");
  s.procs[0].stderr.emit("data", "Tunnel");
  s.procs[0].emit("close", 1);
  assert.match(s.last().error, /nicht bereitstellen/);
  await s.pass(FIRST_DELAY);
  assert.strictEqual(s.procs.length, 2);
  s.procs[1].stderr.emit("data", "Unable to reach the origin");
  s.procs[1].emit("close", 1);
  assert.match(s.last().error, /lokalen Server nicht/);
  s.ctl.stop();
  await s.pass(MAX_DELAY);
  assert.strictEqual(s.procs.length, 2);
});

test("failed starts wait 4 s, then 8 s, and a working tunnel resets that", async (t) => {
  const s = await setup(t);
  s.procs[0].stderr.emit("data", "quick tunnel provisioning failed with status 429");
  s.procs[0].emit("close", 1);
  assert.strictEqual(s.last().status, "error");
  assert.match(s.last().error, /429/);
  await s.pass(FIRST_DELAY - 100);
  assert.strictEqual(s.procs.length, 1);
  await s.pass(100);
  assert.strictEqual(s.procs.length, 2);

  s.procs[1].emit("close", 1);
  await s.pass(7900);
  assert.strictEqual(s.procs.length, 2);
  await s.pass(100);
  assert.strictEqual(s.procs.length, 3);

  s.procs[2].stderr.emit("data", URL_A);
  assert.deepStrictEqual(s.last(), { status: "online", url: URL_A });
  s.procs[2].emit("close", 1);
  await s.pass(FIRST_DELAY);
  assert.strictEqual(s.procs.length, 4);
});

test("an address that arrives in two pieces is found", async (t) => {
  const s = await setup(t);
  s.procs[0].stderr.emit("data", URL_A.slice(0, 20));
  assert.strictEqual(s.last().status, "starting");
  s.procs[0].stderr.emit("data", URL_A.slice(20) + " |");
  assert.strictEqual(s.last().url, URL_A);
});

test("a start that fails with error and close is retried once", async (t) => {
  const s = await setup(t);
  s.procs[0].emit("error", new Error("EACCES"));
  s.procs[0].emit("close", -1);
  assert.match(s.last().error, /EACCES/);
  await s.pass(FIRST_DELAY);
  assert.strictEqual(s.procs.length, 2);
});

test("several restarts in a row leave one process, the old one stays silent", async (t) => {
  const s = await setup(t);
  s.ctl.restart();
  await s.pass(500);
  s.ctl.restart();
  s.ctl.restart();
  await s.pass(5000);
  assert.strictEqual(s.procs.length, 2);
  assert.ok(s.procs[0].killed && !s.procs[1].killed);
  s.procs[0].stderr.emit("data", URL_A);
  s.procs[0].emit("close", 0);
  assert.strictEqual(s.last().status, "starting");
  await s.pass(MAX_DELAY);
  assert.strictEqual(s.procs.length, 2);
});

test("after a network change a tunnel that recovers keeps its address", async (t) => {
  const answers = [false, false, true];
  const s = await setup(t, { probe: async () => answers.shift() });
  s.procs[0].stderr.emit("data", URL_A);
  s.ctl.recheck();
  await s.pass(60000);
  assert.strictEqual(answers.length, 0);
  assert.strictEqual(s.procs.length, 1);
  assert.strictEqual(s.last().url, URL_A);
});

test("after a network change a dead tunnel is replaced", async (t) => {
  let probes = 0;
  const s = await setup(t, { probe: async () => (probes++, false) });
  s.procs[0].stderr.emit("data", URL_A);
  s.ctl.recheck();
  s.ctl.recheck(); // the next change while the check still runs
  await s.pass(30000);
  assert.strictEqual(probes, 5);
  assert.strictEqual(s.procs.length, 2);
  assert.ok(s.procs[0].killed);
  s.procs[1].stderr.emit("data", URL_B);
  assert.strictEqual(s.last().url, URL_B);
});

test("a network change ends the waiting time after failures", async (t) => {
  const s = await setup(t);
  for (let i = 0; i < 4; i++) {
    s.procs[i].emit("close", 1);
    await s.pass(i < 3 ? MAX_DELAY : 0);
  }
  s.ctl.recheck();
  await s.pass(1200);
  assert.strictEqual(s.procs.length, 5);
});

test("after stop nothing starts or reports any more", async (t) => {
  const s = await setup(t, { probe: async () => false });
  s.procs[0].stderr.emit("data", URL_A);
  s.ctl.recheck();
  s.ctl.stop();
  const reported = s.states.length;
  s.procs[0].emit("close", 0);
  s.ctl.restart();
  await s.pass(MAX_DELAY);
  assert.ok(s.procs[0].killed);
  assert.strictEqual(s.procs.length, 1);
  assert.strictEqual(s.states.length, reported);
});
