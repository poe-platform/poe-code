import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { paletteuse } from "./paletteuse.js";

function frame() {
  const data = new Uint8Array(1024);
  for (let i = 0; i < 256; i++) data.set([i, 255 - i, i, 255], i * 4);
  return { data, width: 16, height: 16, ptsSeconds: 0, durationSeconds: 1, keyframe: true };
}
const options = "dither=none:debug_kdtree=/stats";

it("reserves tree scratch, report text and retained output, and releases them on failure", async () => {
  const input = frame(), baseline = new MediaBudgetTracker();
  let length = 0;
  await paletteuse([input, input], [input], options, baseline, undefined, async (_file, text) => { length = text.length; });
  const { peakMemoryBytes, currentMemoryBytes } = baseline.getStats();
  assert.equal(currentMemoryBytes, 2048);
  assert.ok(length > 20000);
  for (const limits of [{ maxMemoryBytes: 201 }, { maxMemoryBytes: peakMemoryBytes + 199 }, { maxOutputBytes: length - 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(200);
    let writes = 0;
    await assert.rejects(paletteuse([input, input], [input], options, budget, undefined,
      async () => { writes++; }), { limitName: Object.keys(limits)[0] });
    assert.equal(writes, 0);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
  const exact = new MediaBudgetTracker({ maxMemoryBytes: peakMemoryBytes, maxOutputBytes: length });
  await paletteuse([input, input], [input], options, exact, undefined, async () => {});
  assert.equal(exact.getStats().currentMemoryBytes, 2048);
});

it("checks CPU and cancellation during tree construction before publishing a report", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop tree");
    let checks = 0, writes = 0;
    budget.allocateMemory(200);
    budget.checkCpu = () => {
      if (++checks === 10) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    await assert.rejects(paletteuse([frame()], [frame()], options, budget, controller.signal,
      async () => { writes++; }), error => error === reason);
    assert.equal(writes, 0);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("refreshes the tree with a changed palette and releases frames if its writer fails", async () => {
  const first = frame(), second = { ...frame(), ptsSeconds: 1 };
  second.data.fill(255);
  const reports: string[] = [], budget = new MediaBudgetTracker(), reason = new Error("write failed");
  budget.allocateMemory(200);
  await assert.rejects(paletteuse([first, second], [first, second], `${options}:new=1`, budget, undefined,
    async (file, text) => {
      assert.equal(file, "/stats");
      reports.push(text);
      if (reports.length === 2) throw reason;
    }), error => error === reason);
  assert.equal(reports.length, 2);
  assert.equal(reports[0]!.split("fillcolor=").length - 1, 256);
  assert.equal(reports[1], 'digraph {\n    node [style=filled fontsize=10 shape=box]\n node0 [label="[65535]0 0 " fillcolor="#FFFFFF" fontcolor="#000000"]\n}\n');
  assert.equal(budget.getStats().currentMemoryBytes, 200);
});

it("omits duplicate and transparent colors from the tree without mutating the palette", async () => {
  const input = frame();
  input.data.fill(255);
  input.data.set([0, 255, 0, 0], 0);
  const original = input.data.slice();
  let report = "";
  await paletteuse([input], [input], options, new MediaBudgetTracker(), undefined,
    async (_file, text) => { report = text; });
  assert.equal(report.split("fillcolor=").length - 1, 1);
  assert.ok(report.includes('fillcolor="#FFFFFF"'));
  assert.deepEqual(input.data, original);
});
