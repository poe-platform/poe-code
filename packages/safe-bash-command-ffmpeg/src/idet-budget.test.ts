import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { idet } from "./idet.js";

const diagnostics = { logLevel: 0, async write() {} };

function frame(width = 64, height = 64) {
  const data = new Uint8Array(width * height * 4);
  const pixels = new Uint8Array(width * height);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 0, fullRange: 1 } };
}

async function collect(frames: ReturnType<typeof idet>) {
  const output = [];
  for await (const frame of frames) output.push(frame);
  return output;
}

it("retains pixel storage and clocks without a clip or frame copy", async () => {
  const input = frame(256, 256);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4096 });
  const output = await collect(idet([input], "half_life=2", "gray", budget, diagnostics));
  assert.equal(output[0]!.data, input.data);
  assert.equal(output[0]!.native, input.native);
  assert.equal(output[0]!.ptsSeconds, input.ptsSeconds);
  assert.equal(output[0]!.durationSeconds, input.durationSeconds);
  assert.ok(budget.getStats().currentMemoryBytes > 0);
  assert.ok(budget.getStats().peakMemoryBytes > budget.getStats().currentMemoryBytes);
});

it("budgets retained detector state and output metadata", async () => {
  for (const limit of [1, 4096]) {
    await assert.rejects(collect(idet([frame(), frame(), frame()], "", "gray",
      new MediaBudgetTracker({ maxMemoryBytes: limit }), diagnostics)), { limitName: "maxMemoryBytes" });
  }
});

it("checks pixel work and preserves budget rejection", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("pixel work exhausted");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw reason; };
  await assert.rejects(collect(idet([frame(256, 256)], "half_life=0.5", "gray", budget, diagnostics)), error => error === reason);
  assert.equal(checks, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("cancels within a frame and releases retained state without a summary", async () => {
  const controller = new AbortController();
  const reason = new Error("stop idet");
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(collect(idet([frame(256, 256)], "half_life=0.5", "gray", budget,
    { logLevel: 32, async write() { assert.fail("summary after cancellation"); } }, controller.signal)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("reads one frame ahead and closes the source when the consumer stops", async () => {
  let read = 0, closed = false;
  const input = frame();
  async function* source() {
    try { while (true) { read++; yield input; } }
    finally { closed = true; }
  }
  const budget = new MediaBudgetTracker();
  const frames = idet(source(), "", "gray", budget, diagnostics);
  await frames.next();
  assert.equal(read, 2);
  const retained = budget.getStats().currentMemoryBytes;
  await frames.return(undefined);
  assert.equal(closed, true);
  assert.ok(budget.getStats().currentMemoryBytes < retained);
});

it("rejects unsupported options and input formats explicitly", async () => {
  await assert.rejects(collect(idet([frame()], "unknown=1", "gray", new MediaBudgetTracker(), diagnostics)), /idet: unsupported options/);
  const input = frame();
  await assert.rejects(collect(idet([{ ...input, native: { ...input.native, format: 0 } }], "", "yuv420p",
    new MediaBudgetTracker(), diagnostics)), /idet: requires 8-bit grayscale input/);
});

it("distinguishes top-first and bottom-first fields and annotates frame flags", async () => {
  for (const topFirst of [true, false]) {
    const inputs = Array.from({ length: 4 }, (_, n) => {
      const input = frame(8, 8);
      for (let y = 0; y < 8; y++) input.native.pixels.fill(40 * n + 20 * (topFirst ? y % 2 : 1 - y % 2), y * 8, (y + 1) * 8);
      return input;
    });
    const outputs = await collect(idet(inputs, "", "gray", new MediaBudgetTracker(), diagnostics));
    assert.equal(outputs.length, inputs.length);
    for (const [index, output] of outputs.entries()) {
      assert.equal(output.filterMetadata!["lavfi.idet.single.current_frame"], topFirst ? "tff" : "bff");
      assert.equal(output.filterMetadata!["lavfi.idet.multiple.current_frame"], topFirst ? "tff" : "bff");
      assert.equal(output.interlaced, true);
      assert.equal(output.topFieldFirst, topFirst);
      assert.equal(output.native, inputs[index]!.native);
    }
  }
});

it("identifies which field is repeated", async () => {
  for (const repeatedTop of [true, false]) {
    const before = frame(8, 8), after = frame(8, 8);
    for (let y = repeatedTop ? 1 : 0; y < 8; y += 2) after.native.pixels.fill(200, y * 8, (y + 1) * 8);
    const outputs = await collect(idet([before, after], "", "gray", new MediaBudgetTracker(), diagnostics));
    assert.equal(outputs[0]!.filterMetadata!["lavfi.idet.repeated.current_frame"], "neither");
    assert.equal(outputs[1]!.filterMetadata!["lavfi.idet.repeated.current_frame"], repeatedTop ? "top" : "bottom");
  }
});
