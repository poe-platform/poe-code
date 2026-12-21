import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { photosensitivity } from "./photosensitivity.js";

function frame(value = 200, width = 128, height = 128) {
  const pixels = new Uint8Array(width * height).fill(value);
  const data = new Uint8Array(width * height * 4);
  for (let p = 0; p < pixels.length; p++) data.set([value, value, value, 255], p * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    filterMetadata: { origin: "test" },
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 0, fullRange: 1 } };
}

async function collect(frames: ReturnType<typeof photosensitivity>) {
  const output = [];
  for await (const frame of frames) output.push(frame);
  return output;
}

it("preserves each input clock and metadata while repeating independent pixels", async () => {
  const first = frame(), second = { ...frame(0), ptsSeconds: 1.5 };
  const budget = new MediaBudgetTracker();
  const output = await collect(photosensitivity([first, second], "", "gray", budget));
  assert.equal(output[0]!.data, first.data);
  assert.notEqual(output[1]!.data, first.data);
  assert.deepEqual(output[1]!.data, first.data);
  assert.equal(output[1]!.ptsSeconds, second.ptsSeconds);
  assert.equal(output[1]!.durationSeconds, second.durationSeconds);
  assert.equal(output[1]!.filterMetadata!.origin, "test");
  assert.ok(Number(output[1]!.filterMetadata!["lavfi.photosensitivity.factor"]) < 0);
  assert.equal(budget.getStats().currentMemoryBytes, 5 * 128 * 128 + 2 * 528);
});

it("charges scratch and replacement pixels before allocating", async () => {
  for (const maxMemoryBytes of [128 * 128 + 247, 6 * 128 * 128 + 248 + 1055]) {
    await assert.rejects(collect(photosensitivity([frame(), frame(0)], "", "gray",
      new MediaBudgetTracker({ maxMemoryBytes }))), { limitName: "maxMemoryBytes" });
  }
});

it("checks work during grid sampling, retention, blending, and output", async () => {
  for (const stop of [3, 8, 14, 18, 22]) {
    const budget = new MediaBudgetTracker();
    let checks = 0;
    const reason = new Error("pixel work exhausted");
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(collect(photosensitivity([frame(0), frame(255)], "", "gray", budget)), error => error === reason);
    assert.equal(checks, stop);
    assert.ok(budget.getStats().currentMemoryBytes <= 5 * 128 * 128 + 2 * 528);
  }
});

it("cancels within a frame and releases retained state", async () => {
  const controller = new AbortController();
  const reason = new Error("stop photosensitivity");
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(collect(photosensitivity([frame(200, 256, 256)], "", "gray", budget, controller.signal)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("stops without reading ahead and releases retained state on early return", async () => {
  let read = 0, closed = false;
  const input = frame();
  async function* source() {
    try { while (true) { read++; yield input; } }
    finally { closed = true; }
  }
  const budget = new MediaBudgetTracker();
  const frames = photosensitivity(source(), "", "gray", budget);
  await frames.next();
  assert.equal(read, 1);
  await frames.return(undefined);
  assert.equal(closed, true);
  assert.equal(budget.getStats().currentMemoryBytes, 528);
});

it("rejects changing dimensions and unsupported formats", async () => {
  for (const frames of [[frame(), frame(0, 4, 4)], [{ ...frame(), native: { ...frame().native, format: 0 } }]]) {
    await assert.rejects(collect(photosensitivity(frames, "", "rgb24", new MediaBudgetTracker())), /photosensitivity:/);
  }
});

it("uses current pixels when an upstream filter invalidates native storage", async () => {
  const input = frame(0);
  input.native.pixels.fill(255);
  input.native.rgba = new Uint8Array(0);
  const output = await collect(photosensitivity([input, frame(1)], "", "gray", new MediaBudgetTracker()));
  assert.equal(output[0]!.filterMetadata!["lavfi.photosensitivity.frame-badness"], "0.000000");
  assert.equal(output[1]!.data[0], 1);
});

it("releases failed reservations and unfinished output without releasing emitted frames", async () => {
  for (const maxMemoryBytes of [128 * 128 + 247, 6 * 128 * 128 + 248 + 1055]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(collect(photosensitivity([frame(), frame(0)], "", "gray", budget)), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, maxMemoryBytes < 128 * 128 + 248 ? 0 : 528);
  }
  const budget = new MediaBudgetTracker();
  const reason = new Error("stop during output");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 22) throw reason; };
  await assert.rejects(collect(photosensitivity([frame(0), frame(255)], "", "gray", budget)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 528);
});
