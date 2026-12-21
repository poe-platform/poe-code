import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { smartblur } from "./smartblur.js";

function frame() {
  const width = 48, height = 48;
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i * 73 % 256);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 5, fullRange: 0 } };
}

const options = "lr=1:ls=0:lt=0:cr=1.5:cs=1:ct=-12";

it("charges chroma scratch before allocating it and releases it after each plane", async () => {
  const input = frame();
  const retained = input.data.byteLength + input.native.pixels.byteLength;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: retained + 1 });
  await assert.rejects(smartblur([input], options, "yuv444p", budget), { limitName: "maxMemoryBytes" });
  const unlimited = new MediaBudgetTracker();
  const output = await smartblur([input, input], options, "yuv444p", unlimited);
  assert.equal(unlimited.getStats().currentMemoryBytes, retained * 2);
  assert.equal(output.length, 2);
  assert.equal(output[0]!.ptsSeconds, input.ptsSeconds);
  assert.equal(output[0]!.durationSeconds, input.durationSeconds);
  assert.notEqual(output[0]!.native!.pixels, input.native.pixels);
  assert.deepEqual(output[0]!.native!.pixels.subarray(0, 48 * 48), input.native.pixels.subarray(0, 48 * 48));
});

it("checks CPU and cancellation within chroma processing and releases scratch on failure", async () => {
  for (const cancel of [false, true]) {
    const input = frame();
    const before = input.native.pixels.slice();
    const controller = new AbortController();
    const reason = new Error("stop chroma filtering");
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 4) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(smartblur([input], options, "yuv444p", budget, controller.signal), error => error === reason);
    assert.deepEqual(input.native.pixels, before);
    assert.equal(budget.getStats().currentMemoryBytes, input.data.byteLength + input.native.pixels.byteLength);
  }
});
