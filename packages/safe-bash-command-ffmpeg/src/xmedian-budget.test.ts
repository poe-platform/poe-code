import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { parseXmedianOptions, xmedian } from "./xmedian.js";

function inputs(width = 16, count = 3): MediaVideoFrame[][] {
  return Array.from({ length: count }, (_, input) => Array.from({ length: 2 }, (_, index) => {
    const data = new Uint8Array(width * width * 4);
    const pixels = new Uint8Array(width * width * 3);
    for (let plane = 0; plane < 3; plane++) pixels.fill(20 + 30 * ((input + plane) % count) + index,
      plane * width * width, (plane + 1) * width * width);
    return { width, height: width, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
      native: { pixels, rgba: data, width, height: width, format: 5, colorspace: 5, fullRange: 0 } };
  }));
}

it("bounds retained frames, sample sorting and conversion scratch before allocation", async () => {
  const source = inputs();
  const before = structuredClone(source);
  const retained = 16 * 16 * 7 * 2;
  const limit = retained + 16 * 16 * 7 + 128 + 3;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: limit });
  const output = await xmedian(source, parseXmedianOptions(""), budget);
  assert.equal(output.length, 2);
  assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25]);
  assert.equal(budget.getStats().peakMemoryBytes, limit);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
  for (const maxMemoryBytes of [2, 3, limit - 1]) {
    await assert.rejects(xmedian(source, parseXmedianOptions(""), new MediaBudgetTracker({ maxMemoryBytes })), /maxMemoryBytes/);
  }
  assert.deepEqual(source, before);
  assert.deepEqual(await xmedian([[], [], []], parseXmedianOptions(""), new MediaBudgetTracker({ maxMemoryBytes: 0 })), []);
});

it("checks cancellation and CPU during selected and copied plane work", async () => {
  for (const [planes, count] of [[0, 3], [7, 3], [7, 255]]) {
    const source = inputs(64, count);
    const options = parseXmedianOptions(`inputs=${count}:planes=${planes}`);
    const controller = new AbortController();
    const reason = new Error("cancel median filtering");
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 4) controller.abort(reason); };
    await assert.rejects(xmedian(source, options, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    checks = 0;
    budget.checkCpu = () => { if (++checks === 4) throw new Error("CPU limit"); };
    await assert.rejects(xmedian(source, options, budget), /CPU limit/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("copies disabled planes from the center input independently of the percentile", async () => {
  const source = inputs(1);
  for (const planes of [0, 1, 2, 4, 7]) for (const percentile of [0, 0.5, 1]) {
    const output = await xmedian(source, parseXmedianOptions(`planes=${planes}:percentile=${percentile}`), new MediaBudgetTracker());
    for (let frame = 0; frame < 2; frame++) for (let plane = 0; plane < 3; plane++) {
      assert.equal(output[frame]!.native!.pixels[plane], planes & (1 << plane)
        ? 20 + 60 * percentile + frame : source[1]![frame]!.native!.pixels[plane]);
    }
  }
});

it("averages adjacent ranks for an even input count", async () => {
  for (const [percentile, expected] of [[0, 35], [0.5, 65], [1, 95]]) {
    const output = await xmedian(inputs(1, 4), parseXmedianOptions(`inputs=4:percentile=${percentile}`), new MediaBudgetTracker());
    assert.deepEqual(Array.from(output[0]!.native!.pixels), [expected, expected, expected]);
  }
});

it("validates xmedian options and incompatible inputs", async () => {
  for (const argument of ["inputs=2", "inputs=256", "planes=-1", "planes=16", "planes=NaN",
    "percentile=-0.1", "percentile=1.1", "percentile=NaN", "percentile=", "unknown=1"]) {
    assert.throws(() => parseXmedianOptions(argument), /xmedian:/);
  }
  assert.deepEqual(parseXmedianOptions("3:4:1"), { inputs: 3, planes: 4, percentile: 1 });
  for (const change of [
    (source: MediaVideoFrame[][]) => { source.pop(); },
    (source: MediaVideoFrame[][]) => { source[1]!.pop(); },
    (source: MediaVideoFrame[][]) => { source[1]![0] = { ...source[1]![0]!, width: 17 }; },
    (source: MediaVideoFrame[][]) => { source[1]![0] = { ...source[1]![0]!, ptsSeconds: 1 }; },
    (source: MediaVideoFrame[][]) => { source[1]![0] = { ...source[1]![0]!, native: { ...source[1]![0]!.native!, rgba: new Uint8Array() } }; },
    (source: MediaVideoFrame[][]) => { source[1]![0] = { ...source[1]![0]!, native: { ...source[1]![0]!.native!, format: 0 } }; }
  ]) {
    const source = inputs();
    change(source);
    await assert.rejects(xmedian(source, parseXmedianOptions(""), new MediaBudgetTracker()), /xmedian:/);
  }
});

it("releases temporary reservations when the sorting buffer exceeds the memory limit", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 10 });
  budget.allocateMemory(7);
  await assert.rejects(xmedian(inputs(1, 4), parseXmedianOptions("inputs=4"), budget), /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 7);
});
