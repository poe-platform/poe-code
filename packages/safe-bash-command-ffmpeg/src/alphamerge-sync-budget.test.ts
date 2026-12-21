import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { alphamerge, parseAlphamergeGraph } from "./alphamerge.js";

function frames(rate: number, count = 4) {
  return Array.from({ length: count }, (_, index) => ({ width: 8, height: 8,
    data: new Uint8Array(256).fill(index + 1), ptsSeconds: index / rate, durationSeconds: 1 / rate, keyframe: true }));
}

it("selects preceding or nearest mattes, retains earlier ties, and extends main timing", async () => {
  for (const [mode, paired] of [["", [1, 1, 2, 3, 4]], ["default", [1, 1, 2, 3, 4]],
    ["0", [1, 1, 2, 3, 4]], ["nearest", [1, 2, 2, 3, 4]], ["1", [1, 2, 2, 3, 4]]] as const) {
    const main = frames(4), mattes = frames(3);
    const graph = parseAlphamergeGraph(`alphamerge${mode ? `=ts_sync_mode=${mode}` : ""}`, [])!;
    const output = await alphamerge(main, mattes, graph.repeatLast, new MediaBudgetTracker(), undefined, graph.shortest, graph.nearest);
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75, 1]);
    // FFmpeg 7.0.2 ff_framesync_dualinput_get changes mainpic->pts only; duration stays with mainpic.
    assert.deepEqual(output.map(frame => frame.durationSeconds), [0.25, 0.25, 0.25, 0.25, 0.25]);
    for (const [index, alpha] of paired.entries()) {
      assert.deepEqual(output[index]!.data, Uint8Array.from({ length: 256 }, (_, byte) => byte % 4 === 3 ? alpha : Math.min(index + 1, 4)));
    }
    for (const stream of [main, mattes]) for (const [index, frame] of stream.entries()) {
      assert.deepEqual(frame.data, new Uint8Array(256).fill(index + 1));
    }
    assert.deepEqual(main.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75]);
  }
});

it("reserves the extra retained frame and releases only owned memory on failure", async () => {
  const caller = 17, retained = 5 * 256;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: caller + retained });
  budget.allocateMemory(caller);
  await alphamerge(frames(4), frames(3), true, budget);
  assert.equal(budget.getStats().currentMemoryBytes, caller + retained);
  for (const limits of [{ maxMemoryBytes: caller + retained - 1 }, { maxFrames: 4 }]) {
    const limited = new MediaBudgetTracker(limits);
    limited.allocateMemory(caller);
    await assert.rejects(alphamerge(frames(4), frames(3), true, limited), /maxMemoryBytes|maxFrames/);
    assert.equal(limited.getStats().currentMemoryBytes, caller);
  }
});

it("checks CPU and cancellation during long timestamp scans", async () => {
  for (const abort of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop timestamp scan");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (abort) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(alphamerge([{ ...frames(1)[0]!, ptsSeconds: 100 }], frames(100, 5000), true,
      budget, controller.signal, false, true), error => error === reason);
    assert.equal(checks, 3);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects invalid timestamp modes before processing frames", () => {
  for (const mode of ["unknown", "", "-1", "2", "0.5"]) {
    assert.throws(() => parseAlphamergeGraph(`alphamerge=ts_sync_mode=${mode}`, []), /ts_sync_mode/);
  }
});
