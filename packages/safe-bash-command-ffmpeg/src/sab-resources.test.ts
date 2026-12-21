import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { sab } from "./sab.js";

function frame(width = 48, height = 48) {
  const data = new Uint8Array(width * height * 4);
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i * 73 % 256);
  return { width, height, data, ptsSeconds: 1, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 5, colorspace: 5, fullRange: 0 } };
}

it("charges retained output and scratch before allocation and releases failed frames", async t => {
  const input = frame();
  const retained = input.data.byteLength + input.native.pixels.byteLength;
  for (const cap of [retained - 1, retained + 1, retained * 2 + 128, retained * 3 + 127]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: cap });
    const reservations: number[] = [];
    const allocate = budget.allocateMemory.bind(budget);
    t.mock.method(budget, "allocateMemory", (bytes: number) => { reservations.push(bytes); allocate(bytes); });
    await assert.rejects(sab([input], "lpfr=0.1:cpfr=0.1", "yuv444p", budget), { limitName: "maxMemoryBytes" });
    assert.equal(reservations[0], retained);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const budget = new MediaBudgetTracker();
  const output = await sab([input, input], "ls=8", "yuv444p", budget);
  assert.equal(budget.getStats().currentMemoryBytes, retained * 2);
  assert.equal(output.length, 2);
  assert.equal(output[0]!.ptsSeconds, 1);
  assert.equal(output[0]!.durationSeconds, 0.25);
  assert.notEqual(output[0]!.native!.pixels, input.native.pixels);
});

for (const stop of ["cpu", "cancel"]) {
  it(`stops inside sab neighborhoods on ${stop} and releases unfinished output`, async () => {
    const input = frame(96, 64), original = input.native.pixels.slice();
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error(`stop sab ${stop}`);
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 4) {
        if (stop === "cancel") controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(sab([input], "lr=4:lpfr=0.1:ls=100:cr=4:cpfr=0.1", "yuv444p", budget, controller.signal), error => error === reason);
    assert.ok(checks <= 5);
    assert.deepEqual(input.native.pixels, original);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}

it("checks cancellation even when timeline filtering is disabled", async () => {
  const controller = new AbortController();
  const reason = new Error("stop disabled sab");
  controller.abort(reason);
  const budget = new MediaBudgetTracker();
  await assert.rejects(sab([frame()], "enable=0", "yuv444p", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
