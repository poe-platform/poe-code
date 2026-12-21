import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createEq } from "./eq.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";
import fixtures from "./fixtures/eq-gamma-frame.json" with { type: "json" };

async function run(fixture: typeof fixtures[number], filter?: string, complex = false) {
  const args = [...fixture.args];
  const index = args.indexOf("-vf");
  if (filter) args[index + 1] = filter;
  if (complex) args.splice(index, 2, "-filter_complex", `[0:v]${args[index + 1]}[out]`, "-map", "[out]");
  const files = new Map([["/in", Buffer.from(fixture.inputHex, "hex")]]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  assert.equal(result.exitCode, 0, stderr);
  return Buffer.from(files.get("/out")!).toString("hex");
}

// Recorded FFmpeg 7.0.2 output: gamma 1.5, 1.75, 2 over three YUV444P frames.
for (const fixture of fixtures) {
  it(`reevaluates gamma and preserves every chroma byte: ${fixture.name}`, async () => {
    assert.equal(await run(fixture), fixture.nativeHex);
  });
}

it("supports positional frame evaluation in a complex graph", async () => {
  const fixture = fixtures[0]!;
  assert.equal(await run(fixture, "eq=1:0:1:1.5+0.25*n:1:1:1:0.5:1", true), fixture.nativeHex);
});

for (const filter of ["null", "eq=eval=frame", "eq=gamma=1+n:gamma_weight=0:eval=frame"]) {
  it(`preserves all frames for ${filter}`, async () => {
    const fixture = fixtures[0]!;
    assert.equal(await run(fixture, filter), fixture.inputHex);
  });
}

it("reuses one admitted lookup table as gamma changes to and from identity", async () => {
  const width = 2, height = 2;
  const pixels = new Uint8Array(12).fill(54);
  const data = new Uint8Array(16);
  const frame = { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 256 + 28 });
  const filter = createEq("gamma=1+mod(n,2):eval=frame", budget);
  assert.equal(await filter(frame), frame);
  const corrected = await filter(frame);
  assert.equal(corrected.native!.pixels[0], 117);
  assert.ok(corrected.native!.pixels.subarray(4).every(value => value === 54));
  budget.releaseMemory(28);
  assert.equal(await filter(frame), frame);
  assert.equal((await filter(frame)).native!.pixels[0], 117);
  assert.equal(budget.getStats().peakMemoryBytes, 284);
  assert.ok(pixels.every(value => value === 54));
});

it("keeps gamma fixed at n=0 with default evaluation", async () => {
  const fixture = fixtures[0]!;
  assert.equal(await run(fixture, "eq=gamma=1.5+0.25*n:gamma_weight=0.5"),
    await run(fixture, "eq=gamma=1.5:gamma_weight=0.5"));
});

it("checks CPU and cancellation before reevaluating the next frame", async () => {
  const width = 2, height = 2;
  const pixels = new Uint8Array(12).fill(54), data = new Uint8Array(16);
  const frame = { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const filter = createEq("gamma=1+n:eval=frame", budget, controller.signal);
    assert.equal(await filter(frame), frame);
    const reason = new Error("stop frame gamma");
    if (cancel) controller.abort(reason);
    else budget.checkCpu = () => { throw reason; };
    await assert.rejects(filter(frame), error => error === reason);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
  const filter = createEq("gamma=1+n:eval=frame", new MediaBudgetTracker({ maxMemoryBytes: 255 }));
  assert.equal(await filter(frame), frame);
  await assert.rejects(filter(frame), { limitName: "maxMemoryBytes" });
  assert.ok(pixels.every(value => value === 54));
});
