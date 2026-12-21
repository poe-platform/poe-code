import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { dctdnoiz } from "./dctdnoiz.js";

function frame(width = 32, height = 32) {
  return { width, height, data: Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 251),
    ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true };
}

it("preserves alpha, uncovered edges and frame metadata while clearing RGB coefficients", async () => {
  const source = frame(35, 35), original = source.data.slice();
  const [result] = await dctdnoiz([source], "n=3:overlap=0:expr=0", new MediaBudgetTracker());
  for (let y = 0; y < source.height; y++) for (let x = 0; x < source.width; x++) {
    for (let channel = 0; channel < 4; channel++) {
      const i = (y * source.width + x) * 4 + channel;
      assert.equal(result!.data[i], channel === 3 || x >= 32 || y >= 32 ? original[i] : 0);
    }
  }
  assert.equal(result!.ptsSeconds, source.ptsSeconds);
  assert.equal(result!.durationSeconds, source.durationSeconds);
  assert.equal(result!.keyframe, source.keyframe);
  assert.deepEqual(source.data, original);
});

it("releases expression storage and retains only completed output", async () => {
  const source = frame(), budget = new MediaBudgetTracker();
  budget.allocateMemory(100);
  await dctdnoiz([source, source], "n=3:overlap=0:expr=0.5", budget);
  assert.equal(budget.getStats().currentMemoryBytes, 100 + source.data.byteLength * 2);
});

it("admits coefficient expression storage before compiling it", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 40000 });
  budget.allocateMemory(100);
  // The frame fits; the parsed expression does not.
  await assert.rejects(dctdnoiz([frame()], `expr=${"0+".repeat(2000)}0`, budget), /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 100);
});

it("releases reservations after expression errors and memory failures", async () => {
  for (const expression of ["unknown", "0/0", "("]) {
    const budget = new MediaBudgetTracker();
    budget.allocateMemory(100);
    await assert.rejects(dctdnoiz([frame()], `expr=${expression}`, budget), /dctdnoiz:/);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
  for (const maxMemoryBytes of [101, 26000, 30000]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(100);
    await assert.rejects(dctdnoiz([frame(), frame()], "overlap=0:expr=0.5", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("meters coefficient processing and yields to cancellation", async () => {
  const source = frame(), budget = new MediaBudgetTracker(), controller = new AbortController();
  budget.allocateMemory(100);
  const reason = new Error("stop coefficient processing");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 80) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(dctdnoiz([source], "n=3:overlap=0:expr=0.5", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 100);
  assert.ok(checks >= 80);
});

it("keeps existing reservations when already cancelled", async () => {
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(100);
  await assert.rejects(dctdnoiz([frame()], "expr=0", budget, AbortSignal.abort()));
  assert.equal(budget.getStats().currentMemoryBytes, 100);
});
