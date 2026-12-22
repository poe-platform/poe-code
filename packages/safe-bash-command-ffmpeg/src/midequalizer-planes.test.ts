import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { midequalizer } from "./midequalizer.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: four YUV444P frames, five masks, three sizes.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/midequalizer-planes.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, string>; hex: string;
}[];
for (const sample of cases) {
  it(`matches recorded ${sample.name}`, async () => {
    const files = Object.fromEntries(Object.entries(sample.files).map(([path, hex]) => [`/${path}`, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(sample.hex, "hex"));
    for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  });
}

function frame(width = 4, height = 1) {
  const pixels = new Uint8Array(width * height * 3).fill(100);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 1 } };
}

for (const option of ["", "0", "planes=2", "planes=5", "planes=15:"]) {
  it(`uses the last tied rank independently per plane (${option || "default"})`, async () => {
    const main = frame(), reference = frame();
    main.native.pixels.set([0, 0, 20, 20, 40, 40, 80, 80, 60, 60, 100, 100]);
    reference.native.pixels.set([0, 0, 0, 255, 0, 20, 20, 60, 0, 40, 40, 80]);
    const original = main.native.pixels.slice();
    const mask = option === "0" ? 0 : option === "planes=2" ? 2 : option === "planes=5" ? 5 : 15;
    const filtered = [0, 0, 137, 137, 30, 30, 70, 70, 50, 50, 90, 90];
    const [output] = await midequalizer([main], [reference], option, new MediaBudgetTracker());
    assert.deepEqual([...output!.native!.pixels], filtered.map((value, i) => mask & (1 << Math.floor(i / 4)) ? value : original[i]));
    assert.deepEqual(main.native.pixels, original);
    assert.equal(output!.ptsSeconds, main.ptsSeconds);
    assert.equal(output!.durationSeconds, main.durationSeconds);
    assert.equal(output!.native!.rgba, output!.data);
    assert.deepEqual(output!.data, scaleVideoPicture(output!, main.width, main.height));
  });
}

it("reserves live outputs and bounded histogram and conversion scratch", async () => {
  const input = frame(128, 128), retained = input.data.length + input.native.pixels.length;
  const scratch = 2304 + 4096 * 14 + 128;
  const peak = retained * 2 + scratch;
  for (const maxMemoryBytes of [2303, retained + 2303, peak - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(midequalizer([input, input], [input, input], "", budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: peak });
  await midequalizer([input, input], [input, input], "", budget);
  assert.equal(budget.getStats().peakMemoryBytes, peak);
  assert.equal(budget.getStats().currentMemoryBytes, retained * 2);
  assert.equal(budget.getStats().decodedFrames, 2);
});

it("releases live outputs on cancellation and CPU limits in each plane and conversion", async () => {
  const input = frame(128, 128);
  for (const planes of [0, 7]) for (const stop of [3, 8, 12, 16, 22]) for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop midequalizer");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === stop) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(midequalizer([input, input], [input, input], `planes=${planes}`, budget, controller.signal),
      error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects invalid masks, mismatched native layouts, and frame limits", async () => {
  const input = frame();
  for (const option of ["planes=", "planes=-1", "planes=16", "planes=NaN", "planes=1.5", "unknown=1", "1:2"]) {
    await assert.rejects(midequalizer([input], [input], option, new MediaBudgetTracker()), /midequalizer:/);
  }
  for (const native of [{ ...input.native, format: 8 }, { ...input.native, pixels: new Uint8Array(1) }]) {
    await assert.rejects(midequalizer([input], [{ ...input, native }], "", new MediaBudgetTracker()), /midequalizer:/);
  }
  for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(midequalizer([input], [input], "", budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("preserves the destination when the YUV output exceeds its byte limit", async () => {
  const sample = cases[0]!;
  const volume = Volume.fromJSON({ ...Object.fromEntries(Object.entries(sample.files)
    .map(([path, hex]) => [`/${path}`, Buffer.from(hex, "hex")])), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: 767 } }), {
    command: "ffmpeg", args: ["-y", ...sample.args], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(volume.readFileSync("/out").toString(), "KEEP");
});

it("keeps RGBA conversion consistent across full chunks and the final partial chunk", async () => {
  const input = frame(129, 33);
  for (let i = 0; i < input.native.pixels.length; i++) input.native.pixels[i] = (i * 37 + Math.floor(i / 129)) % 256;
  const [output] = await midequalizer([input], [input], "", new MediaBudgetTracker());
  assert.deepEqual(output!.native!.pixels, input.native.pixels);
  assert.deepEqual(output!.data, scaleVideoPicture(output!, input.width, input.height));
});
