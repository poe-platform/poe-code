import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createXfadeTransition } from "./xfade.js";

function frame(size: number, value: number) {
  return { width: size, height: size, ptsSeconds: 0, durationSeconds: 1,
    keyframe: true, data: new Uint8Array(size * size * 4).fill(value) };
}

it("parses a custom expression once across changing frame areas and repeated frames", async () => {
  const expression = "A*P+B*(1-P)" + "+0".repeat(16);
  const iterate = String.prototype[Symbol.iterator];
  let scans = 0;
  String.prototype[Symbol.iterator] = function (this: string) {
    if (this === expression) scans++;
    return iterate.call(this);
  };
  try {
    const transition = createXfadeTransition("custom", expression);
    for (const size of [16, 32, 64]) {
      for (const progress of [0.5, 0.25]) {
        const budget = new MediaBudgetTracker();
        const output = await transition(frame(size, 40), frame(size, 60), progress, budget);
        assert.deepEqual(output, new Uint8Array(size * size * 4).fill(progress === 0.5 ? 50 : 55));
        assert.equal(scans, 1);
      }
    }
    await createXfadeTransition("custom", expression)(frame(1, 40), frame(1, 60), 0.5, new MediaBudgetTracker());
    assert.equal(scans, 2, "each transition owns its parsed expression");
  } finally { String.prototype[Symbol.iterator] = iterate; }
});

it("retains registers across samples and frames without running skipped branches", async () => {
  const transition = createXfadeTransition("custom", "if(P,st(0,ld(0)+1),st(0,100));ld(0)");
  const a = frame(1, 40), b = frame(1, 60);
  assert.deepEqual(await transition(a, b, 0.5, new MediaBudgetTracker()), Uint8Array.of(1, 2, 3, 4));
  assert.deepEqual(await transition(a, b, 0.5, new MediaBudgetTracker()), Uint8Array.of(5, 6, 7, 8));
  assert.deepEqual(await transition(a, b, 0, new MediaBudgetTracker()), Uint8Array.of(100, 100, 100, 100));
  assert.deepEqual(await createXfadeTransition("custom", "ld(0)")(a, b, 0.5, new MediaBudgetTracker()), new Uint8Array(4));
});

it("validates skipped functions and rejects nonfinite custom results", async () => {
  for (const expression of ["if(1,A,unknown(0))", "if(1,A,UNKNOWN)", "if(1,A,sin(0,1))", "A+", "1/0", "sqrt(-1)"]) {
    await assert.rejects(async () => createXfadeTransition("custom", expression)(frame(1, 40), frame(1, 60), 0.5,
      new MediaBudgetTracker()), /xfade: invalid/);
  }
});

it("checks CPU budgets inside a single sample's nested coefficient work", async () => {
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw new Error("CPU checkpoint"); };
  const transition = createXfadeTransition("custom", "taylor(taylor(0,0),0)");
  await assert.rejects(transition(frame(1, 40), frame(1, 60), 0.5, budget), /CPU checkpoint/);
  assert.equal(checks, 3);
});

it("honors cancellation during coefficient work and before a frame", async () => {
  const controller = new AbortController();
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) controller.abort(new Error("cancel xfade")); };
  const transition = createXfadeTransition("custom", "taylor(taylor(0,0),0)");
  await assert.rejects(transition(frame(1, 40), frame(1, 60), 0.5, budget, controller.signal), /cancel xfade/);
  await assert.rejects(transition(frame(1, 40), frame(1, 60), 0.5, budget, controller.signal), /cancel xfade/);
});

for (const [expression, expected] of [
  ["random(0)*255", [58, 244, 18, 11, 34, 81, 218, 143]],
  ["randomi(0,20,200)", [61, 192, 32, 28, 44, 77, 174, 121]],
  ["st(1,ld(1)+1);taylor(1,0.5)+ld(1)", [2, 3, 4, 5, 6, 7, 8, 9]],
  ["st(1,ld(1)+1);root(ld(0)-7,10)+ld(1)", [8, 9, 10, 11, 12, 13, 14, 15]]
] as const) {
  it(`retains expression state across frames: ${expression}`, async () => {
    const transition = createXfadeTransition("custom", expression);
    const a = frame(1, 40), b = frame(1, 60);
    for (let index = 0; index < 2; index++) {
      assert.deepEqual(await transition(a, b, 0.5, new MediaBudgetTracker()),
        Uint8Array.from(expected.slice(index * 4, index * 4 + 4)));
    }
  });
}

it("checks cancellation while compiling a long expression", async () => {
  const controller = new AbortController();
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) controller.abort(new Error("cancel parsing")); };
  await assert.rejects(createXfadeTransition("custom", "A" + "+0".repeat(4096))(
    frame(1, 40), frame(1, 60), 0.5, budget, controller.signal), /cancel parsing/);
});
