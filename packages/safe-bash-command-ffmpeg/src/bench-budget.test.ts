import assert from "node:assert/strict";
import { it, mock } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { bench } from "./bench.js";

const quiet = { logLevel: 0, async write() {} };
const input = { width: 1, height: 1, data: new Uint8Array([80, 80, 80, 255]),
  ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true, filterMetadata: { origin: "test" } };

it("bench reuses pixels and preserves frame state without mutating its input", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1024 });
  for await (const frame of bench(bench([input], "start", budget, quiet), "stop", budget, quiet)) {
    assert.equal(frame.data, input.data);
    assert.deepEqual(frame, input);
  }
  assert.deepEqual(input.filterMetadata, { origin: "test" });
  assert.ok(budget.getStats().peakMemoryBytes < 1024);
});

it("bench measures the interval and maintains running statistics in seconds", async () => {
  const times = [1000, 1002, 2000, 2006];
  const clock = mock.method(performance, "now", () => times.shift()!);
  const reports: string[] = [];
  const budget = new MediaBudgetTracker();
  try {
    for await (const frame of bench(bench([input, input], "start", budget, quiet), "stop", budget,
      { logLevel: 40, async write(text) { reports.push(text); } })) assert.equal(frame.data, input.data);
  } finally { clock.mock.restore(); }
  assert.deepEqual(reports, [
    "[bench] t:0.002000 avg:0.002000 max:0.002000 min:0.002000\n",
    "[bench] t:0.006000 avg:0.004000 max:0.006000 min:0.002000\n"
  ]);
});

it("bench charges state and metadata before allocation", async () => {
  for (const maxMemoryBytes of [31, 64]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(bench([input], "start", budget, quiet).next(), { limitName: "maxMemoryBytes" });
    assert.ok(budget.getStats().peakMemoryBytes > maxMemoryBytes);
  }
});

it("bench preserves CPU failures and cancellation reasons and releases its state", async () => {
  for (const abort of [false, true]) {
    const controller = new AbortController();
    const reason = new Error("stop bench");
    const budget = new MediaBudgetTracker();
    budget.checkCpu = () => {
      if (abort) setTimeout(() => controller.abort(reason), 0);
      else throw reason;
    };
    await assert.rejects(bench([input], "start", budget, quiet, controller.signal).next(), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("bench propagates diagnostic failures and closes its upstream source", async () => {
  const reason = new Error("sink failed");
  let closed = false;
  async function* source() {
    try { yield { ...input, filterMetadata: { "lavfi.bench.start_time": "0" } }; }
    finally { closed = true; }
  }
  const budget = new MediaBudgetTracker();
  await assert.rejects(bench(source(), "stop", budget,
    { logLevel: 40, async write() { throw reason; } }).next(), error => error === reason);
  assert.equal(closed, true);
});
