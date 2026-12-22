import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { entropy } from "./entropy.js";

async function collect(frames: ReturnType<typeof entropy>) {
  const output = [];
  for await (const frame of frames) output.push(frame);
  return output;
}

function frame(size: number) {
  const data = new Uint8Array(size * 4);
  const pixels = new Uint8Array(size).fill(255, size / 2);
  return { width: size, height: 1, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width: size, height: 1, format: 8, colorspace: 0, fullRange: 1 } };
}

for (const mode of ["normal", "diff"]) {
  describe(`entropy ${mode} budgets`, () => {
    it("retains pixel buffers and clocks while budgeting only histogram and metadata", async () => {
      const input = frame(16384);
      const budget = new MediaBudgetTracker({ maxMemoryBytes: 2048 });
      const output = await collect(entropy([input], `mode=${mode}`, "gray", budget));
      assert.equal(output[0]!.data, input.data);
      assert.equal(output[0]!.native, input.native);
      assert.equal(output[0]!.ptsSeconds, input.ptsSeconds);
      assert.equal(output[0]!.durationSeconds, input.durationSeconds);
      assert.equal(output[0]!.filterMetadata![`lavfi.entropy.entropy.${mode}.Y`], "1.000000");
      assert.ok(budget.getStats().peakMemoryBytes > budget.getStats().currentMemoryBytes);
      assert.ok(budget.getStats().currentMemoryBytes > 0);
    });

    it("rejects histogram and accumulated metadata beyond the memory budget", async () => {
      for (const limit of [1023, 1600]) {
        const budget = new MediaBudgetTracker({ maxMemoryBytes: limit });
        await assert.rejects(collect(entropy([frame(4), frame(4)], `mode=${mode}`, "gray", budget)), { limitName: "maxMemoryBytes" });
      }
    });

    it("preserves caller reservations when metadata allocation fails", async () => {
      const budget = new MediaBudgetTracker({ maxMemoryBytes: 4096 + 1200 });
      budget.allocateMemory(4096);
      await assert.rejects(collect(entropy([frame(4)], `mode=${mode}`, "gray", budget)), { limitName: "maxMemoryBytes" });
      assert.equal(budget.getStats().currentMemoryBytes, 4096);
    });

    it("checks pixel work in batches and preserves caller rejection", async () => {
      const budget = new MediaBudgetTracker();
      const reason = new Error("exhausted pixel work");
      let checks = 0;
      budget.checkCpu = () => { if (++checks === 3) throw reason; };
      await assert.rejects(collect(entropy([frame(16384)], `mode=${mode}`, "gray", budget)), error => error === reason);
      assert.equal(checks, 3);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    });

    it("cooperatively cancels during a frame and releases scratch memory", async () => {
      const controller = new AbortController();
      const reason = new Error("stop entropy");
      const budget = new MediaBudgetTracker();
      budget.checkCpu = () => { setTimeout(() => controller.abort(reason), 0); };
      await assert.rejects(collect(entropy([frame(65536)], `mode=${mode}`, "gray", budget, controller.signal)), error => error === reason);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    });

    it("releases the histogram when the consumer stops early", async () => {
      const budget = new MediaBudgetTracker();
      const frames = entropy([frame(4), frame(4)], `mode=${mode}`, "gray", budget);
      await frames.next();
      const retained = budget.getStats().currentMemoryBytes;
      await frames.return(undefined);
      assert.ok(budget.getStats().currentMemoryBytes < retained);
    });

    for (const format of ["yuv444p", "gbrp"]) {
      it(`charges each ${format} plane and retains the original frame buffers`, async () => {
        const input = frame(16);
        input.native.format = format === "yuv444p" ? 5 : 71;
        input.native.pixels = new Uint8Array(48);
        const budget = new MediaBudgetTracker();
        let checks = 0;
        budget.checkCpu = () => { checks++; };
        const [output] = await collect(entropy([input], `mode=${mode}`, format, budget));
        assert.equal(checks, 3);
        assert.equal(output!.data, input.data);
        assert.equal(output!.native, input.native);
        assert.equal(Object.keys(output!.filterMetadata!).length, 6);
        assert.ok(budget.getStats().currentMemoryBytes >= 3 * 384);
      });

      it(`reserves ${format} metadata before allocation and releases the histogram on rejection`, async () => {
        const input = frame(16);
        input.native.format = format === "yuv444p" ? 5 : 71;
        input.native.pixels = new Uint8Array(48);
        const budget = new MediaBudgetTracker({ maxMemoryBytes: 2048 });
        await assert.rejects(collect(entropy([input], `mode=${mode}`, format, budget)), { limitName: "maxMemoryBytes" });
        assert.equal(budget.getStats().currentMemoryBytes, 0);
      });

      it(`honors cancellation between ${format} planes`, async () => {
        const input = frame(16);
        input.native.format = format === "yuv444p" ? 5 : 71;
        input.native.pixels = new Uint8Array(48);
        const controller = new AbortController();
        const reason = new Error("stop after first plane");
        const budget = new MediaBudgetTracker();
        budget.checkCpu = () => controller.abort(reason);
        await assert.rejects(collect(entropy([input], `mode=${mode}`, format, budget, controller.signal)), error => error === reason);
        assert.equal(budget.getStats().currentMemoryBytes, 0);
      });
    }
  });
}
