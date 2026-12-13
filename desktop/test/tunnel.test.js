const test = require("node:test");
const assert = require("node:assert");
const { nextDelay, FIRST_DELAY, MAX_DELAY } = require("../src/tunnel");

test("retry delay doubles and stops at the cap", () => {
  assert.strictEqual(nextDelay(FIRST_DELAY), 8000);
  assert.strictEqual(nextDelay(8000), 16000);
  assert.strictEqual(nextDelay(16000), 32000);
  assert.strictEqual(nextDelay(32000), MAX_DELAY);
  assert.strictEqual(nextDelay(MAX_DELAY), MAX_DELAY);
});

test("the first retry waits long enough for a 429 to clear", () => {
  assert.ok(FIRST_DELAY >= 2000, "a 2 s retry walks straight into the limit");
  assert.ok(MAX_DELAY <= 120000, "a presenter should not wait minutes for a tunnel");
  assert.ok(FIRST_DELAY < MAX_DELAY);
});
