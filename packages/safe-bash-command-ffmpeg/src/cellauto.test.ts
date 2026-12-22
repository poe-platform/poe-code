import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./cellauto-fixtures.json" with { type: "json" };
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { renderCellauto } from "./cellauto.js";

it("rejects invalid cellauto scroll options", () => {
  for (const scroll of ["-1", "2", "0.5", "invalid"]) {
    const render = renderCellauto(16, 8, 4, 4, { scroll }, new MediaBudgetTracker());
    assert.throws(() => render.next(), /cellauto: invalid scroll/);
  }
});

it("keeps one history buffer while scrolling across multiple wraps", () => {
  const budget = new MediaBudgetTracker();
  const render = renderCellauto(16, 8, 20, 4, { seed: "42", scroll: "1" }, budget);
  let result = render.next();
  while (!result.done) result = render.next();
  assert.equal(result.value.length, 20);
  assert.equal(budget.getStats().currentMemoryBytes, 20 * 16 * 8 * 4);
  assert.equal(budget.getStats().peakMemoryBytes, 20 * 16 * 8 * 4 + 16 * 8 + 16 + 288);
});

it("checks CPU during cellauto prefill and releases its history on failure", () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("generation CPU limit");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw reason; };
  const render = renderCellauto(16, 8, 4, 4, { seed: "42", scroll: "1" }, budget);
  assert.throws(() => { while (!render.next().done) { /* drain cooperative work */ } }, error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

// Recorded FFmpeg 7.0.2 RGB24 output, independently checked against rule 110.
for (const fixture of fixtures) {
  it(`renders seeded cellauto ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({});
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand({ limits: fixture.limits }), {
      args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(createHash("sha256").update(output).digest("hex"), fixture.sha256);
    const frameBytes = output.length / 4;
    assert.deepEqual(fixture.lit.map((_, i) =>
      output.subarray(i * frameBytes, (i + 1) * frameBytes).filter((v, j) => j % 3 === 0 && v === 255).length
    ), fixture.lit);
  });
}

for (const [limit, value] of [["maxMemoryBytes", 100], ["maxMemoryBytes", 1800], ["maxFrames", 2], ["maxPixelsPerFrame", 100], ["maxOutputBytes", 100]] as const) {
  it(`enforces cellauto ${limit}=${value}`, async () => {
    const volume = Volume.fromJSON({});
    const errors: Uint8Array[] = [];
    const result = await executeWithVolume(createFfmpegCommand({ limits: { ...fixtures[0]!.limits, [limit]: value } }), {
      args: fixtures[0]!.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
    } as never, volume);
    assert.notEqual(result.exitCode, 0);
    assert.ok(Buffer.concat(errors).toString().includes(limit), Buffer.concat(errors).toString());
    assert.equal(volume.existsSync("/out"), false);
  });
}

it("cancels cellauto generation before writing output", async () => {
  const volume = Volume.fromJSON({});
  const controller = new AbortController();
  const args = [...fixtures[0]!.args];
  args[args.indexOf("-i") + 1] = "cellauto=s=1024x1024:r=4:seed=42:full=1";
  const running = executeWithVolume(createFfmpegCommand(), {
    args, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  } as never, volume);
  const timer = setImmediate(() => controller.abort(new Error("cancel cellauto")));
  try {
    await assert.rejects(running, /cancel cellauto/);
    assert.equal(volume.existsSync("/out"), false);
  } finally { clearImmediate(timer); }
});
