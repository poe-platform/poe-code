import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { realtime } from "./realtime.js";

const frame = { width: 1, height: 1, data: new Uint8Array([10, 10, 10, 255]),
  ptsSeconds: 0, durationSeconds: 0.1, keyframe: true };

it("delivers frames on their relative schedule and retains only bounded state", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
    now += delay;
    queueMicrotask(callback);
    return 0;
  });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 128 });
  const frames = [0, 0.1, 0.2, 0.3].map(ptsSeconds => ({ ...frame, ptsSeconds }));
  const stream = realtime(frames, "speed=4", budget);
  for (let i = 0; i < frames.length; i++) {
    assert.equal((await stream.next()).value, frames[i]);
    assert.equal(now, i * 25);
    // Time spent downstream reduces the next sleep rather than accumulating drift.
    now += 5;
  }
  assert.equal((await stream.next()).done, true);
  assert.equal(budget.getStats().peakMemoryBytes, 128);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("resets after excessive lateness and resumes pacing from the new clock", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
    now += delay;
    queueMicrotask(callback);
    return 0;
  });
  const stream = realtime([frame, { ...frame, ptsSeconds: 0.1 }, { ...frame, ptsSeconds: 0.2 }], "", new MediaBudgetTracker());
  await stream.next();
  now = 3000;
  await stream.next();
  assert.equal(now, 3000);
  await stream.next();
  assert.equal(now, 3100);
  await stream.return(undefined);
});

it("releases state when the memory budget rejects pacing", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 127 });
  await assert.rejects(realtime([frame], "", budget).next(), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU limits during long waits and releases its state", async (t) => {
  let now = 0;
  const waits: number[] = [];
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (callback: () => void, delay = 0) => {
    waits.push(delay);
    now += delay;
    queueMicrotask(callback);
    return 0;
  });
  const reason = new Error("CPU limit");
  const budget = new MediaBudgetTracker();
  t.mock.method(budget, "checkCpu", () => { if (now >= 1000) throw reason; });
  const stream = realtime([frame, { ...frame, ptsSeconds: 2 }], "", budget);
  await stream.next();
  await assert.rejects(stream.next(), error => error === reason);
  assert.deepEqual(waits, [1000]);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("cancels without a timer leak and preserves the abort reason", async (t) => {
  const controller = new AbortController();
  const reason = new Error("cancel pacing");
  t.mock.method(Date, "now", () => 0);
  t.mock.method(globalThis, "setTimeout", () => {
    queueMicrotask(() => controller.abort(reason));
    return 123;
  });
  const clear = t.mock.method(globalThis, "clearTimeout", () => {});
  const remove = t.mock.method(controller.signal, "removeEventListener");
  const budget = new MediaBudgetTracker();
  const stream = realtime([frame, { ...frame, ptsSeconds: 0.1 }], "", budget, controller.signal);
  await stream.next();
  await assert.rejects(stream.next(), error => error === reason);
  assert.deepEqual(clear.mock.calls[0]!.arguments, [123]);
  assert.equal(remove.mock.callCount(), 1);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("yields to cancellation when no frames require sleeping", async () => {
  const controller = new AbortController();
  const reason = new Error("stop repeated frames");
  const budget = new MediaBudgetTracker();
  const source = (function* () { while (true) yield frame; })();
  setTimeout(() => controller.abort(reason), 0);
  await assert.rejects(async () => {
    for await (const item of realtime(source, "", budget, controller.signal)) assert.equal(item, frame);
  }, error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
