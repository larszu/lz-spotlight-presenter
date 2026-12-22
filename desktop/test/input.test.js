// Drives the real input helper. Runs on Windows in CI; on macOS only with
// LZ_INPUT_TEST=1 because it needs the Accessibility permission.
const test = require("node:test");
const assert = require("node:assert");
const { execFileSync } = require("child_process");

const enabled = process.platform === "win32" || (process.platform === "darwin" && process.env.LZ_INPUT_TEST === "1");

function cursor() {
  if (process.platform === "win32") {
    const out = execFileSync("powershell.exe", ["-NoProfile", "-Command",
      "Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; \"$($p.X) $($p.Y)\""]).toString();
    const [x, y] = out.trim().split(/\s+/).map(Number);
    return { x, y };
  }
  const out = execFileSync("osascript", ["-l", "JavaScript", "-e",
    'ObjC.import("CoreGraphics"); const p=$.CGEventGetLocation($.CGEventCreate(null)); p.x+" "+p.y']).toString();
  const [x, y] = out.trim().split(/\s+/).map(Number);
  return { x, y };
}

test("relative mouse move reaches the system cursor", { skip: !enabled }, async () => {
  const input = require("../src/input");
  input.warmUp();
  if (process.platform === "win32") {
    // The CI runner has no mouse; its cursor ignores relative moves until it
    // has been placed once.
    execFileSync("powershell.exe", ["-NoProfile", "-Command",
      "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(300,300)"]);
  }
  const a = cursor();
  input.move(-40, -30);
  // The first start compiles the C# wrapper; on a busy runner that takes longer
  // than any fixed pause. The move waits in the helper's input until then.
  let b = a;
  for (const end = Date.now() + 60000; b.x === a.x && b.y === a.y && Date.now() < end; b = cursor()) {
    await new Promise((r) => setTimeout(r, 1000));
  }
  input.move(40, 30);
  await new Promise((r) => setTimeout(r, 500));
  input.stopInput();
  assert.ok(b.x < a.x && b.y < a.y, `cursor did not move: ${JSON.stringify({ a, b })} helper: ${input.lastError()}`);
});
