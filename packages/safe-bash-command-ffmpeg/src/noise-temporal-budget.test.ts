import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { noiseUniform } from "./noise-uniform.js";

function frame() {
  const pixels = new Uint8Array(8 * 8 * 4).fill(128);
  const data = new Uint8Array(pixels.length);
  return { width: 8, height: 8, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width: 8, height: 8, format: 79, colorspace: 5, fullRange: 0 } };
}

for (const flags of ["t", "u+t"]) describe(`temporal ${flags}`, () => {
  it("reserves separate random states for all temporal planes and releases scratch memory", async () => {
    const input = frame();
    const temporaryBytes = 4 * (5120 + 4096 * 2 + 64 * 4) + 32;
    const outputBytes = input.data.length + input.native.pixels.length;
    for (const maxMemoryBytes of [temporaryBytes - 1, temporaryBytes + 3 * outputBytes - 1]) {
      const budget = new MediaBudgetTracker({ maxMemoryBytes });
      await assert.rejects(noiseUniform([input, input, input], `alls=34:allf=${flags}`, budget),
        { limitName: "maxMemoryBytes" });
      budget.allocateMemory(maxMemoryBytes);
    }
    const budget = new MediaBudgetTracker({ maxMemoryBytes: temporaryBytes + 3 * outputBytes });
    const output = await noiseUniform([input, input, input], `alls=34:allf=${flags}`, budget);
    assert.equal(budget.getStats().peakMemoryBytes, temporaryBytes + 3 * outputBytes);
    assert.notDeepEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
    assert.notDeepEqual(output[1]!.native!.pixels, output[2]!.native!.pixels);
    assert.equal(output[2]!.ptsSeconds, input.ptsSeconds);
    assert.equal(output[2]!.durationSeconds, input.durationSeconds);
    assert.equal(output[2]!.native!.rgba, output[2]!.data);
    assert.ok(input.native.pixels.every(value => value === 128));
    budget.allocateMemory(temporaryBytes);
  });

  it("keeps static planes fixed when another plane uses temporal noise", async () => {
    const input = frame();
    const output = await noiseUniform([input, input, input], `c0s=12:c0f=${flags === "t" ? "0" : "u"}:c3s=42:c3f=${flags}`, new MediaBudgetTracker());
    for (const current of output.slice(1)) {
      assert.deepEqual(current.native!.pixels.subarray(0, 64), output[0]!.native!.pixels.subarray(0, 64));
      assert.deepEqual(current.native!.pixels.subarray(64, 192), input.native.pixels.subarray(64, 192));
      assert.notDeepEqual(current.native!.pixels.subarray(192), output[0]!.native!.pixels.subarray(192));
    }
  });

  for (const cancel of [false, true]) {
    it(`honors ${cancel ? "cancellation" : "CPU limits"} while refreshing later frames and releases memory`, async () => {
      const input = frame();
      const budget = new MediaBudgetTracker({ maxMemoryBytes: 100_000 });
      const controller = new AbortController();
      const reason = new Error("stop temporal noise");
      const allocateMemory = budget.allocateMemory.bind(budget);
      let outputs = 0;
      let timer: ReturnType<typeof setImmediate> | undefined;
      budget.allocateMemory = bytes => {
        allocateMemory(bytes);
        if (bytes === input.data.length + input.native.pixels.length && ++outputs === 2 && cancel) {
          timer = setImmediate(() => controller.abort(reason));
        }
      };
      budget.checkCpu = () => { if (!cancel && outputs === 2) throw reason; };
      try {
        await assert.rejects(noiseUniform([input, input, input], `c0s=12:c0f=${flags}`, budget, controller.signal),
          error => error === reason);
        assert.equal(outputs, 2);
        budget.allocateMemory(100_000);
      } finally { clearImmediate(timer); }
    });
  }
});
