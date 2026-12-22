import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { noiseUniform } from "./noise-uniform.js";

function frame(width = 16, height = 16) {
  const pixels = new Uint8Array(width * height * 4).fill(128);
  const data = new Uint8Array(pixels.length);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 79, colorspace: 5, fullRange: 0 } };
}

it("bounds pattern state per active plane and releases reservations on failure", async () => {
  const input = frame();
  const temporaryBytes = 5120 + 4096 * 2 + 288;
  const outputBytes = input.data.length + input.native.pixels.length;
  for (const maxMemoryBytes of [temporaryBytes - 1, temporaryBytes + outputBytes - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(noiseUniform([input], "c3s=24:c3f=p", budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: temporaryBytes + 2 * outputBytes });
  const output = await noiseUniform([input, input], "c3s=24:c3f=p", budget);
  assert.equal(budget.getStats().peakMemoryBytes, temporaryBytes + 2 * outputBytes);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * outputBytes);
  assert.deepEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
  assert.deepEqual(output[0]!.native!.pixels.subarray(0, 768), input.native.pixels.subarray(0, 768));
  assert.ok(input.native.pixels.every(value => value === 128));
});

it("wraps pattern offsets at 4096 with fixed-size tables", async () => {
  for (const [width, height] of [[4100, 1], [1, 4100]]) {
    const [output] = await noiseUniform([frame(width, height)], "c0s=100:c0f=p", new MediaBudgetTracker());
    assert.deepEqual(output!.native!.pixels.subarray(4096, 4100), output!.native!.pixels.subarray(0, 4));
  }
});

for (const during of ["initialization", "pixels"]) {
  for (const cancel of [false, true]) {
    it(`honors ${cancel ? "cancellation" : "CPU exhaustion"} during pattern ${during}`, async () => {
      const budget = new MediaBudgetTracker();
      const controller = new AbortController();
      const reason = new Error("stop pattern noise");
      let checks = 0;
      let timer: ReturnType<typeof setImmediate> | undefined;
      budget.checkCpu = () => {
        if (++checks !== (during === "initialization" ? 2 : 12)) return;
        if (cancel) timer = setImmediate(() => controller.abort(reason));
        else throw reason;
      };
      try {
        await assert.rejects(noiseUniform([frame(256, 256)], "c0s=24:c0f=p", budget, controller.signal),
          error => error === reason);
        assert.equal(budget.getStats().currentMemoryBytes, 0);
      } finally { clearImmediate(timer); }
    });
  }
}
