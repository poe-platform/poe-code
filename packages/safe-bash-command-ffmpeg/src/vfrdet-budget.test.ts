import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { vfrdet } from "./vfrdet.js";

const frame = { width: 1, height: 1, data: new Uint8Array([10, 10, 10, 255]),
  ptsSeconds: 2, durationSeconds: 0.25, keyframe: true };

it("passes the original frames and clocks with bounded retained state", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 56 });
  let report = "";
  const stream = vfrdet([frame, frame], 4, budget, { logLevel: 32, async write(text) { report += text; } });
  assert.equal((await stream.next()).value, frame);
  assert.equal((await stream.next()).value, frame);
  assert.equal((await stream.next()).done, true);
  assert.equal(report, "[vfrdet] VFR:0.000000 (0/1)\n");
  assert.equal(budget.getStats().peakMemoryBytes, 56);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("releases state when its memory allocation is rejected", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 55 });
  const stream = vfrdet([frame], 4, budget, { logLevel: 32, async write() { assert.fail("unexpected report"); } });
  await assert.rejects(stream.next(), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("preserves CPU budget failures without emitting a success report", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("CPU budget exhausted");
  budget.checkCpu = () => { throw reason; };
  const stream = vfrdet([frame], 4, budget, { logLevel: 32, async write() { assert.fail("unexpected report"); } });
  await assert.rejects(stream.next(), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("yields cooperatively and preserves cancellation during a long source", async () => {
  const controller = new AbortController();
  const reason = new Error("stop timestamp analysis");
  const budget = new MediaBudgetTracker();
  const source = (function* () { while (true) yield frame; })();
  const stream = vfrdet(source, 4, budget, { logLevel: 32, async write() { assert.fail("unexpected report"); } }, controller.signal);
  setTimeout(() => controller.abort(reason), 0);
  await assert.rejects(async () => { for await (const item of stream) assert.equal(item, frame); }, error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("summarizes and releases state when its consumer closes early", async () => {
  const budget = new MediaBudgetTracker();
  let report = "";
  const stream = vfrdet([frame, frame], 4, budget, { logLevel: 32, async write(text) { report += text; } });
  await stream.next();
  await stream.return(undefined);
  assert.equal(report, "[vfrdet] VFR:-nan (0/0)\n");
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
