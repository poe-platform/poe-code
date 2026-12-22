import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { haldclut } from "./haldclut.js";

function frame(width = 8, height = 8): MediaVideoFrame {
  return { width, height, data: new Uint8Array(width * height * 4).fill(85), ptsSeconds: 0, durationSeconds: 0.25, keyframe: true };
}

it("charges retained Hald outputs and releases them on budget failure", async () => {
  const input = frame(), clut = frame();
  const baseline = new MediaBudgetTracker();
  await haldclut([input, input], [clut], "interp=nearest", baseline);
  assert.equal(baseline.getStats().currentMemoryBytes, (input.data.length + 136) * 2);
  for (const limits of [{ maxMemoryBytes: input.data.length * 2 - 1 }, { maxFrames: 1 }, { maxPixelsPerFrame: 63 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(haldclut([input, input], [clut], "interp=nearest", budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

function frames(rate: number, count = 4) {
  return Array.from({ length: count }, (_, index) => ({
    ...frame(), data: new Uint8Array(256).fill(index * 50), ptsSeconds: index / rate, durationSeconds: 1 / rate
  }));
}

it("selects Hald timestamps and repeats the final main frame without changing input timing", async () => {
  for (const [mode, paired] of [["0", [0, 0, 1, 2, 3]], ["1", [0, 1, 1, 2, 3]]] as const) {
    const main = frames(4);
    const output = await haldclut(main, frames(3), `interp=nearest:ts_sync_mode=${mode}`, new MediaBudgetTracker());
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75, 1]);
    assert.deepEqual(output.map(frame => frame.durationSeconds), Array(5).fill(0.25));
    assert.deepEqual(output.map(frame => frame.data[0]), paired.map(index => index * 50));
    assert.deepEqual(output.map(frame => frame.data[3]), [0, 50, 100, 150, 150]);
    assert.deepEqual(main.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75]);
  }
  const [tie] = await haldclut([{ ...frame(), ptsSeconds: 1 / 6 }], frames(3, 2),
    "interp=nearest:ts_sync_mode=nearest:shortest=1", new MediaBudgetTracker());
  assert.equal(tie!.data[0], 0);
});

it("keeps the first Hald lookup while advancing mixed-rate timestamps", async () => {
  const output = await haldclut(frames(4), frames(3), "interp=nearest:clut=first:ts_sync_mode=nearest", new MediaBudgetTracker());
  assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(output.map(frame => frame.data[0]), [0, 0, 0, 0, 0]);
});

it("preserves Hald EOF policies at unequal rates", async () => {
  for (const option of ["shortest=1", "eof_action=endall", "eof_action=pass", "repeatlast=0"]) {
    const main = frames(4);
    const output = await haldclut(main, frames(2, 2), `interp=nearest:${option}`, new MediaBudgetTracker());
    if (option === "shortest=1" || option === "eof_action=endall") assert.equal(output.length, 3);
    else { assert.equal(output.length, 4); assert.equal(output[3], main[3]); }
    const shorterMain = await haldclut(frames(4), frames(3), `interp=nearest:${option}`, new MediaBudgetTracker());
    assert.equal(shorterMain.length, 4);
  }
});

it("bounds the trailing Hald frame and releases only its own reservations", async () => {
  const retained = 5 * (256 + 136), caller = 17;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: caller + retained });
  budget.allocateMemory(caller);
  await haldclut(frames(4), frames(3), "interp=nearest", budget);
  assert.equal(budget.getStats().currentMemoryBytes, caller + retained);
  for (const limits of [{ maxMemoryBytes: caller + retained - 1 }, { maxFrames: 4 }]) {
    const limited = new MediaBudgetTracker(limits);
    limited.allocateMemory(caller);
    await assert.rejects(haldclut(frames(4), frames(3), "interp=nearest", limited), { limitName: Object.keys(limits)[0] });
    assert.equal(limited.getStats().currentMemoryBytes, caller);
  }
});

it("checks CPU and cancellation while scanning Hald timestamps", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop Hald scan");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks !== 2) return;
      if (cancel) controller.abort(reason);
      else throw reason;
    };
    await assert.rejects(haldclut([{ ...frame(), ptsSeconds: 100 }], frames(100, 5000),
      "interp=nearest", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects invalid Hald timestamp modes before allocation", async () => {
  for (const mode of ["unknown", "", "-1", "2", "0.5"]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(haldclut([frame()], [frame()], `interp=nearest:ts_sync_mode=${mode}`, budget), /ts_sync_mode/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks cancellation inside a Hald frame and releases retained output", async () => {
  const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop Hald lookup");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) controller.abort(reason); };
  await assert.rejects(haldclut([frame(128, 128)], [frame()], "interp=nearest", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("retains alpha and removes stale native pixels after Hald lookup", async () => {
  const input = frame(), original = input.data.slice();
  const native = { pixels: new Uint8Array(8 * 8 * 3), rgba: input.data, width: 8, height: 8, format: 2, colorspace: 2, fullRange: 1 };
  const [output] = await haldclut([{ ...input, native }], [frame()], "interp=nearest", new MediaBudgetTracker());
  assert.equal(output!.native, undefined);
  assert.equal(output!.data[3], 85);
  assert.deepEqual(input.data, original);
});

for (const argument of ["interp=linear", "interp=nearest:clut=invalid", "interp=nearest:repeatlast=2", "interp=nearest:shortest=", "interp=nearest:eof_action=invalid"]) {
  it(`rejects invalid Hald options: ${argument}`, async () => {
    await assert.rejects(haldclut([frame()], [frame()], argument, new MediaBudgetTracker()), /haldclut:/);
  });
}

it("rejects missing or malformed Hald lookup frames before allocating output", async () => {
  for (const reference of [[], [frame(7, 7)], [frame(8, 7)]]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(haldclut([frame()], reference, "interp=nearest", budget), /haldclut:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
