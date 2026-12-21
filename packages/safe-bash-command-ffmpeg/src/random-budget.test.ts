import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { randomFrames } from "./random.js";

const frames = Array.from({ length: 8 }, (_, n) => ({
  width: 1, height: 1, data: new Uint8Array([n, n, n, 255]),
  ptsSeconds: n * n / 4, durationSeconds: (n + 1) / 4, keyframe: true
}));

it("reuses pixels without mutating input and keeps ordered variable timing through EOF", async () => {
  const budget = new MediaBudgetTracker();
  const output = [];
  for await (const frame of randomFrames(frames, "2:42", budget)) output.push(frame);
  const order = [0, 1, 2, 4, 3, 6, 7, 5];
  for (const [n, frame] of output.entries()) {
    assert.equal(frame.data, frames[order[n]!]!.data);
    assert.equal(frame.ptsSeconds, frames[n]!.ptsSeconds);
    assert.equal(frame.durationSeconds, frames[n]!.durationSeconds);
  }
  assert.deepEqual(frames.map(frame => frame.ptsSeconds), [0, 0.25, 1, 2.25, 4, 6.25, 9, 12.25]);
  assert.equal(budget.getStats().currentMemoryBytes, 8 * 128);
  assert.equal(budget.getStats().peakMemoryBytes, 8 * 128 + 320);
});

it("limits the cache and output headers before allocation, and counts retained frames and pixels", async () => {
  for (const [limits, limitName] of [
    [{ maxMemoryBytes: 319 }, "maxMemoryBytes"],
    [{ maxMemoryBytes: 447 }, "maxMemoryBytes"],
    [{ maxFrames: 2 }, "maxFrames"],
    [{ maxPixelsPerFrame: 0 }, "maxPixelsPerFrame"]
  ] as const) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(async () => {
      for await (const frame of randomFrames(frames, "2:42", budget)) assert.fail(`unexpected output at ${frame.ptsSeconds}`);
    }, { limitName });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("reads only the lookahead needed and releases cache state when the consumer stops", async () => {
  const budget = new MediaBudgetTracker();
  let read = 0, closed = false;
  const source = (function* () {
    try { while (true) { read++; yield frames[0]!; } }
    finally { closed = true; }
  })();
  const output = randomFrames(source, "2:42", budget);
  assert.equal((await output.next()).value?.data, frames[0]!.data);
  assert.equal(read, 3);
  await output.return(undefined);
  assert.equal(closed, true);
  assert.equal(budget.getStats().currentMemoryBytes, 128);
});

it("yields during sustained tiny-frame processing and preserves cancellation", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop random");
  const source = (function* () { while (true) yield frames[0]!; })();
  let emitted = 0;
  setTimeout(() => controller.abort(reason), 0);
  await assert.rejects(async () => {
    for await (const frame of randomFrames(source, "2:42", budget, controller.signal)) {
      assert.equal(frame.data, frames[0]!.data);
      emitted++;
    }
  }, error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, emitted * 128);
});

it("preserves CPU failures while draining and releases temporary state", async () => {
  const budget = new MediaBudgetTracker();
  const stream = randomFrames(frames.slice(0, 2), "2:42", budget);
  await stream.next();
  const reason = new Error("stop drain");
  budget.checkCpu = () => { throw reason; };
  await assert.rejects(stream.next(), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 128);
});
