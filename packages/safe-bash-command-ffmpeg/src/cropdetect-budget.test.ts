import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { cropdetect } from "./cropdetect.js";

function frame() {
  const data = new Uint8Array(24 * 24 * 4);
  return { width: 24, height: 24, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels: new Uint8Array(24 * 24), rgba: data, width: 24, height: 24, format: 8, colorspace: 0, fullRange: 1 } };
}
const quiet = { timescale: 4, logLevel: 0, async write() {} };

it("retains pixels, native planes and clocks without allocating image scratch", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2048 });
  const frames = cropdetect([input], "mode=mvedges:skip=0", budget, quiet);
  const { value: output } = await frames.next();
  assert.ok(output);
  assert.equal(output.data, input.data);
  assert.equal(output.native, input.native);
  assert.equal(output.ptsSeconds, input.ptsSeconds);
  assert.equal(output.durationSeconds, input.durationSeconds);
  assert.equal(output.keyframe, input.keyframe);
  assert.equal((await frames.next()).done, true);
  assert.ok(budget.getStats().peakMemoryBytes <= 2048);
});

it("reserves metadata and diagnostic scratch before allocation and releases failed reservations", async () => {
  for (const maxMemoryBytes of [1, 2048]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    let writes = 0;
    const frames = cropdetect([frame()], "mode=mvedges:skip=0", budget,
      { timescale: 4, logLevel: 32, async write() { writes++; } });
    await assert.rejects(frames.next(), { limitName: "maxMemoryBytes" });
    assert.equal(writes, 0);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks CPU on skipped and processed frames", async () => {
  for (const skip of [0, 2]) {
    const budget = new MediaBudgetTracker();
    let checks = 0;
    const reason = new Error("stop crop detection");
    budget.checkCpu = () => { if (++checks === 2) throw reason; };
    const frames = cropdetect([frame(), frame()], `mode=mvedges:skip=${skip}`, budget, quiet);
    assert.equal((await frames.next()).done, false);
    await assert.rejects(frames.next(), error => error === reason);
    assert.equal(checks, 2);
  }
});

it("cancels before work and cooperatively during long runs including skipped frames", async () => {
  for (const skip of [0, 2147483647]) for (const preaborted of [false, true]) {
    const controller = new AbortController();
    const reason = new Error("cancel crop detection");
    if (preaborted) controller.abort(reason);
    const timer = setTimeout(() => controller.abort(reason), 0);
    let pulled = 0;
    function* input() { while (pulled++ < 10000) yield frame(); }
    try {
      await assert.rejects(async () => {
        for await (const output of cropdetect(input(), `mode=mvedges:skip=${skip}`,
          new MediaBudgetTracker(), quiet, controller.signal)) assert.ok(output);
      }, error => error === reason);
      assert.ok(pulled < 10000);
    } finally { clearTimeout(timer); }
  }
});

it("bounds cumulative warning bytes before writing another frame", async () => {
  let written = 0;
  const budget = new MediaBudgetTracker({ maxOutputBytes: 100 });
  const frames = cropdetect([frame(), frame()], "mode=mvedges:skip=0", budget,
    { timescale: 4, logLevel: 24, async write(text) { written += text.length; } });
  assert.equal((await frames.next()).done, false);
  const retained = budget.getStats().currentMemoryBytes;
  await assert.rejects(frames.next(), { limitName: "maxOutputBytes" });
  assert.ok(written > 0 && written <= 100);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
});

it("propagates diagnostic sink failures and cancellation without retaining an unyielded frame", async () => {
  for (const abort of [false, true]) {
    const controller = new AbortController();
    const reason = new Error("stop diagnostic write");
    const budget = new MediaBudgetTracker();
    const frames = cropdetect([frame()], "mode=mvedges:skip=0", budget,
      { timescale: 4, logLevel: 32, async write() { if (abort) controller.abort(reason); else throw reason; } }, controller.signal);
    await assert.rejects(frames.next(), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
