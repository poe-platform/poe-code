import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { resampleAudio } from "./audio-resample.js";

for (const format of ["fltp", "dblp"] as const) {
  for (const count of [1, 2]) {
    const width = format === "fltp" ? 4 : 8;
    const scratch = count * width * (2 + (format === "fltp" ? 8 : 4));
    const outputBytes = count * width * 8;
    for (const remaining of [0, outputBytes + scratch - 1, outputBytes + scratch]) {
      it(`admits ${count} ${format} channels before construction with ${remaining} bytes remaining`, async t => {
        const channels = Array.from({ length: count }, () => Float64Array.from([1, 2, 3, 4], sample => sample / 32768));
        const inputBytes = count * 32;
        const budget = new MediaBudgetTracker({ maxMemoryBytes: inputBytes + remaining });
        budget.allocateMemory(inputBytes);
        const reservations = t.mock.method(budget, "allocateMemory");
        const arrays = t.mock.method(globalThis, format === "fltp" ? "Float32Array" : "Float64Array",
          new Proxy(format === "fltp" ? Float32Array : Float64Array, {}));
        const result = resampleAudio(channels, 8, 1000, 2000, budget, undefined,
          undefined, undefined, 0, undefined, undefined, undefined, undefined, undefined, format);
        if (remaining < outputBytes + scratch) {
          await assert.rejects(result, /maxMemoryBytes/);
          assert.equal(arrays.mock.callCount(), 0);
          assert.equal(budget.getStats().currentMemoryBytes, inputBytes);
        } else {
          const output = await result;
          assert.deepEqual(output.map(channel => Array.from(channel, sample => Math.round(sample * 32768))),
            channels.map(() => [1, 0, 2, 0, 3, 0, 4, 0]));
          assert.deepEqual(reservations.mock.calls.map(call => call.arguments[0]), [outputBytes + scratch]);
          assert.equal(arrays.mock.callCount(), count + 2);
          assert.equal(budget.getStats().currentMemoryBytes, inputBytes + outputBytes);
        }
      });
    }
  }
  for (const failure of ["output", "sums", "lanes", "cancel", "cpu"] as const) {
    it(`releases ${format} output and scratch on ${failure} failure`, async t => {
      const channels = [Float64Array.from([1, 2, 3, 4], sample => sample / 32768)];
      const limits = { maxCpuMs: Infinity };
      const budget = new MediaBudgetTracker(limits);
      budget.allocateMemory(32);
      const controller = new AbortController();
      let allocations = 0;
      t.mock.method(globalThis, format === "fltp" ? "Float32Array" : "Float64Array",
        new Proxy(format === "fltp" ? Float32Array : Float64Array, {
          construct(target, args) {
            allocations++;
            if (allocations === ["output", "sums", "lanes"].indexOf(failure) + 1) throw new Error("allocation failed");
            if (allocations === 3) {
              if (failure === "cancel") controller.abort(new Error("resampling cancelled"));
              if (failure === "cpu") limits.maxCpuMs = -1;
            }
            return Reflect.construct(target, args);
          }
        }));
      await assert.rejects(resampleAudio(channels, 8, 1000, 2000, budget, controller.signal,
        undefined, undefined, 0, undefined, undefined, undefined, undefined, undefined, format),
      failure === "cancel" ? /resampling cancelled/ : failure === "cpu" ? /maxCpuMs/ : /allocation failed/);
      assert.equal(budget.getStats().currentMemoryBytes, 32);
    });
  }
}

it("releases buffers when cancelled at a coefficient-work yield", async t => {
  const input = new Float32Array(32768);
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(input.byteLength);
  const controller = new AbortController();
  t.mock.method(globalThis, "Float32Array", new Proxy(Float32Array, {
    construct(target, args) {
      queueMicrotask(() => controller.abort(new Error("cancel coefficient work")));
      return Reflect.construct(target, args);
    }
  }));
  await assert.rejects(resampleAudio([input], 65536, 1000, 2000, budget, controller.signal), /cancel coefficient work/);
  assert.equal(budget.getStats().currentMemoryBytes, input.byteLength);
});

it("does not reserve scratch for empty output", async t => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 32 });
  budget.allocateMemory(32);
  const reservations = t.mock.method(budget, "allocateMemory");
  const output = await resampleAudio([new Float64Array(4)], 8, 1000, 2000, budget);
  assert.equal(output[0]!.length, 0);
  assert.equal(budget.getStats().currentMemoryBytes, 32);
  assert.ok(reservations.mock.calls.every(call => call.arguments[0] === 0));
});
