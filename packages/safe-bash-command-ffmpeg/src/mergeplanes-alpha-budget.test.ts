import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { mergePlanes, parseMergePlanesMapping } from "./mergeplanes.js";

const mapping = parseMergePlanesMapping("format=yuva444p:map0p=1:map1s=1:map1p=2:map2s=2:map3s=3:map3p=2");
function frame(width = 16) {
  const data = new Uint8Array(width * width * 4);
  return { width, height: width, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { width, height: width, rgba: data,
      pixels: Uint8Array.from({ length: width * width * 3 }, (_, i) => i % 251),
      format: 5, colorspace: 5, fullRange: 0 } };
}

it("reserves alpha output and converter storage before allocation and releases rejected frames", async () => {
  const input = frame();
  const inputs = Array.from({ length: 4 }, () => [input, input]);
  const bytes = 16 * 16 * 8; // Four retained planes and RGBA.
  for (const maxMemoryBytes of [bytes - 1, 2 * bytes + 127, 3 * bytes + 127]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(mergePlanes(inputs, mapping, budget), { limitName: "maxMemoryBytes" });
    budget.allocateMemory(maxMemoryBytes);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 3 * bytes + 128 });
  const output = await mergePlanes(inputs, mapping, budget);
  assert.equal(budget.getStats().peakMemoryBytes, 3 * bytes + 128);
  for (const result of output) {
    assert.equal(result.native!.format, 79);
    assert.equal(result.native!.rgba, result.data);
    assert.deepEqual(result.native!.pixels.subarray(16 * 16 * 3), input.native.pixels.subarray(16 * 16 * 2));
    for (let pixel = 0; pixel < 16 * 16; pixel++) {
      assert.equal(result.data[pixel * 4 + 3], input.native.pixels[16 * 16 * 2 + pixel]);
    }
  }
});

for (const cancel of [false, true]) {
  it(`checks ${cancel ? "cancellation" : "CPU limits"} while copying alpha and releases storage`, async () => {
    const input = frame(256);
    const inputs = Array.from({ length: 4 }, () => [input]);
    const controller = new AbortController();
    const reason = new Error("stop copying alpha samples");
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 2000000 });
    let checks = 0;
    let timer: ReturnType<typeof setImmediate> | undefined;
    // One frame check, then sixteen chunks for each of the three color planes.
    budget.checkCpu = () => {
      if (++checks === 50) {
        if (cancel) timer = setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    try {
      await assert.rejects(mergePlanes(inputs, mapping, budget, controller.signal), error => error === reason);
      assert.ok(checks >= 50);
      budget.allocateMemory(2000000);
    } finally { clearImmediate(timer); }
  });
}
