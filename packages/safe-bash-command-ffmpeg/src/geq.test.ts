import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createGeq } from "./geq.js";
import { parseFilterExpression } from "./filter-expression.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete output hashes recorded with FFmpeg 7.0.2, including all frames.
const cases = JSON.parse(readFileSync(new URL("./fixtures/geq.json", import.meta.url), "utf8")) as {
  name: string; args: string[]; input: string; sha256: string;
}[];
for (const fixture of cases) {
  it(`matches recorded geq ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(createHash("sha256").update(volume.readFileSync("/out") as Buffer).digest("hex"), fixture.sha256);
  });
}

it("preserves 16-bit samples, timing, and immutable input in both byte orders", async () => {
  for (const format of [29, 30]) {
    const pixels = new Uint8Array(18);
    const view = new DataView(pixels.buffer);
    for (let i = 0; i < 9; i++) view.setUint16(i * 2, 1 + i * 257, format === 30);
    const data = Uint8Array.from({ length: 36 }, (_, i) => i % 4 === 3 ? 255 : Math.floor(i / 4));
    const frame = { width: 3, height: 3, data, ptsSeconds: 1.75, durationSeconds: 0.25, keyframe: false,
      native: { width: 3, height: 3, pixels, rgba: data, format, fullRange: 1, colorspace: 5 } };
    const before = structuredClone(frame);
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 134 });
    const result = await createGeq("lum_expr=lum(X,Y)+N+T*4", format === 29 ? "gray16be" : "gray16le", budget)(frame, 3);
    const output = new DataView(result.native!.pixels.buffer);
    assert.deepEqual(Array.from({ length: 9 }, (_, i) => output.getUint16(i * 2, format === 30)),
      [11, 268, 268, 782, 1039, 1039, 782, 1039, 1039]);
    assert.deepEqual(frame, before);
    assert.equal(result.native!.format, format);
    assert.equal(result.native!.rgba, result.data);
    assert.equal(result.ptsSeconds, frame.ptsSeconds);
    assert.equal(result.durationSeconds, frame.durationSeconds);
    assert.equal(result.keyframe, frame.keyframe);
    assert.equal(budget.getStats().currentMemoryBytes, 54);
    assert.equal(budget.getStats().peakMemoryBytes, 134);
    await assert.rejects(createGeq("p(X,Y)", "gray16le", new MediaBudgetTracker({ maxMemoryBytes: 133 }))(frame, 0), /maxMemoryBytes/);
    await assert.rejects(createGeq("p(X,Y)", "gray16le", new MediaBudgetTracker({ maxPixelsPerFrame: 8 }))(frame, 0), /maxPixelsPerFrame/);
  }
});

it("interpolates fractional coordinates and clips out-of-range lookups", async () => {
  const data = Uint8Array.from(Array.from({ length: 9 }, (_, i) => [i * 10, i * 10, i * 10, 255]).flat());
  const frame = { width: 3, height: 3, data, ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  for (const [expression, expected] of [
    ["p(X+0.5,Y+0.5)", [20, 25, 25, 35, 40, 40, 35, 40, 40]],
    ["p(-10,100)", Array(9).fill(30)]
  ] as const) {
    const output = await createGeq(expression, "gray", new MediaBudgetTracker())(frame, 0);
    assert.deepEqual([...output.data.filter((_, i) => i % 4 === 0)], expected);
    assert.equal(output.native, undefined);
  }
  assert.throws(() => parseFilterExpression("p(0,0)", "scale", {}, undefined, undefined, undefined, undefined,
    undefined, () => 1), /unsupported expression/);
  for (const expression of ["p(0)", "p(0,0,0)", "unknown(X,Y)"]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(createGeq(expression, "gray", budget)(frame, 0), /expression/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks cancellation and CPU limits in pixel and expression work and releases failed output", async () => {
  const frame = { width: 4096, height: 2, data: new Uint8Array(4096 * 2 * 4),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  for (const expression of ["p(X,Y)", "taylor(taylor(p(X,Y),0),0)"]) {
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 4) throw new Error("CPU limit"); };
    await assert.rejects(createGeq(expression, "gray", budget)(frame, 0), /CPU limit/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    const controller = new AbortController();
    const reason = new Error("stop geq");
    const cancelBudget = new MediaBudgetTracker();
    const pending = createGeq(expression, "gray", cancelBudget, controller.signal)(frame, 0);
    controller.abort(reason);
    await assert.rejects(pending, error => error === reason);
    assert.equal(cancelBudget.getStats().currentMemoryBytes, 0);
  }
});
