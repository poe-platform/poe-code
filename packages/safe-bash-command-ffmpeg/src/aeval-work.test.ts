import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("cancels nested Taylor work inside one sample with frozen clocks", async (t) => {
  t.mock.method(Date, "now", () => 0);
  t.mock.method(performance, "now", () => 0);
  const controller = new AbortController();
  const reason = new Error("cancel Taylor coefficients");
  let reads = 0;
  let previousReads = 0;
  let checkpoints = 0;
  let cancellation: ReturnType<typeof setImmediate> | undefined;
  // sin(0) keeps the coefficient zero and exposes actual expression work.
  t.mock.method(Math, "sin", () => {
    if (++reads === 1) cancellation = setImmediate(() => controller.abort(reason));
    assert.ok(reads <= 4096, "expression must yield before evaluating thousands of coefficients");
    return 0;
  });
  registerYieldCheckpoint(controller.signal, () => {
    if (reads === 0) return;
    assert.ok(reads - previousReads <= 1024);
    previousReads = reads;
    checkpoints++;
  });
  const volume = Volume.fromJSON({ "/in.raw": Buffer.alloc(8), "/out.raw": "keep" });
  let stderr = "";
  try {
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in.raw",
        "-af", String.raw`aeval=taylor(taylor(sin(val(0))\,0)\,0)`, "-f", "s16le", "/out.raw"],
      cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(reason.message), stderr);
  } catch (error) { assert.equal(error, reason); }
  finally { if (cancellation) clearImmediate(cancellation); }
  assert.ok(checkpoints > 0);
  assert.ok(reads > 0 && reads <= 1024);
  assert.equal(volume.readFileSync("/out.raw", "utf8"), "keep");
});

it("checks the configured CPU budget during nested Taylor coefficients", async (t) => {
  let now = 0;
  let reads = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(Math, "sin", () => {
    now = 2;
    assert.ok(++reads <= 4096, "coefficient work must check the CPU budget");
    return 0;
  });
  const volume = Volume.fromJSON({ "/in.raw": Buffer.alloc(8) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxCpuMs: 1 } }), {
    args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in.raw",
      "-af", String.raw`aeval=taylor(taylor(sin(val(0))\,0)\,0)`, "-f", "s16le", "/out.raw"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxCpuMs"), stderr);
  assert.ok(reads > 0 && reads <= 1024);
  assert.equal(volume.existsSync("/out.raw"), false);
});
