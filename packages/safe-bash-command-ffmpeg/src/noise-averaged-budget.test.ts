import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { noiseUniform } from "./noise-uniform.js";

function frame(width = 16, height = 16) {
  const pixels = new Uint8Array(width * height * 4).fill(128);
  const data = new Uint8Array(pixels.length);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 79, colorspace: 5, fullRange: 0 } };
}

it("bounds averaged histories per plane and retains only output reservations", async () => {
  const input = frame();
  const outputBytes = input.data.length + input.native.pixels.length;
  for (const planes of [1, 4]) {
    const temporaryBytes = planes * (5120 + 4096 * 2 + 256 + 4096 * 3 * 2) + 32;
    const argument = planes === 1 ? "c3s=24:c3f=a" : "alls=24:allf=a";
    for (const maxMemoryBytes of [temporaryBytes - 1, temporaryBytes + 3 * outputBytes - 1]) {
      const budget = new MediaBudgetTracker({ maxMemoryBytes: input.data.length + maxMemoryBytes });
      budget.allocateMemory(input.data.length);
      await assert.rejects(noiseUniform([input, input, input], argument, budget), { limitName: "maxMemoryBytes" });
      assert.equal(budget.getStats().currentMemoryBytes, input.data.length);
    }
    const budget = new MediaBudgetTracker({ maxMemoryBytes: temporaryBytes + 3 * outputBytes });
    const output = await noiseUniform([input, input, input], argument, budget);
    assert.equal(budget.getStats().peakMemoryBytes, temporaryBytes + 3 * outputBytes);
    assert.equal(budget.getStats().currentMemoryBytes, 3 * outputBytes);
    assert.notDeepEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
    assert.equal(output[2]!.ptsSeconds, input.ptsSeconds);
    assert.equal(output[2]!.durationSeconds, input.durationSeconds);
    assert.equal(output[2]!.native!.rgba, output[2]!.data);
    assert.ok(input.native.pixels.every(value => value === 128));
  }
});

it("bounds averaged history for wide and tall frames and updates between column chunks", async () => {
  for (const [width, height] of [[4100, 1], [1, 4100]] as const) {
    const input = frame(width, height);
    const temporaryBytes = 5120 + 4096 * 2 + 288 + 4096 * 3 * 2;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: temporaryBytes + 2 * input.data.length });
    const [output] = await noiseUniform([input], "c0s=100:c0f=a", budget);
    assert.equal(budget.getStats().currentMemoryBytes, 2 * input.data.length);
    assert.notDeepEqual(output!.native!.pixels.subarray(4096, 4100), output!.native!.pixels.subarray(0, 4));
    assert.deepEqual(output!.native!.pixels.subarray(width * height), input.native.pixels.subarray(width * height));
  }
});

for (const during of ["initialization", "later rows"]) {
  for (const cancel of [false, true]) {
    it(`honors ${cancel ? "cancellation" : "CPU limits"} during averaged noise ${during}`, async () => {
      const input = frame(128, 128);
      const budget = new MediaBudgetTracker();
      const controller = new AbortController();
      const reason = new Error("stop averaged noise");
      const allocateMemory = budget.allocateMemory.bind(budget);
      let outputs = 0, checks = 0;
      let timer: ReturnType<typeof setImmediate> | undefined;
      budget.allocateMemory = bytes => {
        allocateMemory(bytes);
        if (bytes === 2 * input.data.length) outputs++;
      };
      budget.checkCpu = () => {
        if (during === "initialization" ? ++checks !== 2 : outputs !== 2) return;
        if (cancel) timer ??= setImmediate(() => controller.abort(reason));
        else throw reason;
      };
      try {
        await assert.rejects(noiseUniform([input, input, input], "c0s=24:c0f=a", budget, controller.signal),
          error => error === reason);
        assert.equal(outputs, during === "initialization" ? 0 : 2);
        assert.equal(budget.getStats().currentMemoryBytes, 0);
      } finally { clearImmediate(timer); }
    });
  }
}
