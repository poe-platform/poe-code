import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { alphamerge } from "./alphamerge.js";

function frame(index: number, width = 8, height = 8) {
  return { width, height, data: new Uint8Array(width * height * 4).fill(index + 1),
    ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true };
}

it("reserves retained frames and bypasses without allocating or changing source pixels", async () => {
  for (const repeat of [false, true]) {
    const main = [frame(0), frame(1), frame(2), frame(3)], mattes = [frame(0), frame(1)];
    const caller = 17, retained = (repeat ? 4 : 2) * 256;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: caller + retained });
    budget.allocateMemory(caller);
    const output = await alphamerge(main, mattes, repeat, budget);
    assert.equal(output.length, 4);
    assert.equal(budget.getStats().currentMemoryBytes, caller + retained);
    for (let index = 0; index < 4; index++) {
      assert.deepEqual(main[index]!.data, new Uint8Array(256).fill(index + 1));
      if (!repeat && index >= 2) assert.equal(output[index], main[index]);
      else assert.equal(output[index]!.data[3], Math.min(index + 1, 2));
    }
    const limited = new MediaBudgetTracker({ maxMemoryBytes: caller + retained - 1 });
    limited.allocateMemory(caller);
    await assert.rejects(alphamerge(main, mattes, repeat, limited), { limitName: "maxMemoryBytes" });
    assert.equal(limited.getStats().currentMemoryBytes, caller);
  }
});

it("checks CPU and cancellation within a large frame and releases its reservation", async () => {
  for (const abort of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop matte");
    let checks = 0;
    budget.checkCpu = () => {
      if (budget.getStats().currentMemoryBytes > 0 && ++checks === 2) {
        if (abort) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(alphamerge([frame(0, 128, 128)], [frame(0, 128, 128)], true, budget, controller.signal),
      error => error === reason);
    assert.equal(checks, 2);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks cancellation after the matte ends, including bypassed frames", async () => {
  for (const repeat of [false, true]) {
    const controller = new AbortController(), reason = new Error("stop at EOF"), budget = new MediaBudgetTracker();
    const main = [frame(0), frame(1)];
    Object.defineProperty(main, 1, { get() { controller.abort(reason); return frame(1); } });
    await assert.rejects(alphamerge(main, [frame(0)], repeat, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
