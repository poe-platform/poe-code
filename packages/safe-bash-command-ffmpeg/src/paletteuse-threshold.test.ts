import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { paletteuse } from "./paletteuse.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: three RGBA frames at each size, strict thresholds
// of 1 and 255, and a transparent green palette entry whose RGB is retained.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/paletteuse-threshold.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string> };
  model: { expected: string };
}[];

for (const fixture of cases) it(`matches recorded paletteuse threshold ${fixture.case.name}`, async () => {
  const volume = Volume.fromJSON(Object.fromEntries(Object.entries(fixture.case.files)
    .map(([path, hex]) => [path, Buffer.from(hex, "hex")])));
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: fixture.case.args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.model.expected, "hex"));
});

it("rejects invalid alpha thresholds before reserving memory", async () => {
  for (const value of ["", "-1", "256", "1.5", "NaN", "Infinity", "no"]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(paletteuse([], [], `dither=none:alpha_threshold=${value}`, budget), /paletteuse: invalid alpha_threshold/);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});

it("uses strict alpha comparisons, including zero, and preserves transparent palette RGB", async () => {
  const palette = { width: 16, height: 16, data: new Uint8Array(1024).fill(255),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  palette.data.set([0, 255, 0, 0], 1020);
  for (const threshold of [0, 1, 128, 255]) {
    const input = { ...palette, width: 2, height: 1,
      data: Uint8Array.of(255, 255, 255, Math.max(0, threshold - 1), 255, 255, 255, threshold) };
    const [output] = await paletteuse([input], [palette], `dither=none:alpha_threshold=${threshold}`, new MediaBudgetTracker());
    assert.deepEqual([...output!.data], [
      ...(threshold ? [0, 255, 0, 0] : [255, 255, 255, 255]), 255, 255, 255, 255
    ]);
  }
});

it("reserves threshold output frames and releases failed allocations without losing caller memory", async () => {
  const palette = { width: 16, height: 16, data: new Uint8Array(1024).fill(255),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  palette.data.set([0, 255, 0, 0], 1020);
  const input = { ...palette, data: new Uint8Array(1024) };
  const baseline = new MediaBudgetTracker();
  await paletteuse([input, input], [palette], "dither=none:alpha_threshold=1", baseline);
  const peak = baseline.getStats().peakMemoryBytes;
  assert.equal(baseline.getStats().currentMemoryBytes, 2048);
  assert.ok(peak < 2048 + 8192);
  for (const maximum of [1, peak - input.data.length - 1, peak - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maximum + 200 });
    budget.allocateMemory(200);
    await assert.rejects(paletteuse([input, input], [palette], "dither=none:alpha_threshold=1", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

for (const cancel of [false, true]) it(`meters fully transparent pixels for ${cancel ? "cancellation" : "CPU"}`, async () => {
  const palette = { width: 16, height: 16, data: new Uint8Array(1024).fill(255),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  palette.data.set([0, 255, 0, 0], 1020);
  const input = { ...palette, width: 128, height: 128, data: new Uint8Array(128 * 128 * 4) };
  const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop transparent mapping");
  let checks = 0;
  budget.checkCpu = () => {
    if (++checks === 2) {
      if (cancel) setImmediate(() => controller.abort(reason));
      else throw reason;
    }
  };
  await assert.rejects(paletteuse([input], [palette], "dither=none:alpha_threshold=1", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
