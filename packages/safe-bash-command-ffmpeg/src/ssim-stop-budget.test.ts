import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { ssim } from "./ssim.js";

function frame(width = 128, height = 64) {
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 256);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
}

it("stops at either input EOF, including empty inputs, without changing input arrays", async () => {
  const input = frame(8, 8);
  for (const argument of ["shortest=1", "eof_action=endall", "shortest=0:eof_action=endall"]) {
    for (const [main, reference] of [[[input, input], [input]], [[input], [input, input]], [[input], []], [[], [input]]]) {
      const length = main!.length;
      const budget = new MediaBudgetTracker();
      let stats = "";
      const output = await ssim(main!, reference!, `f=/stats:${argument}`, budget, async (file, text) => {
        assert.equal(file, "/stats"); stats = text;
      });
      assert.deepEqual(output, main!.slice(0, Math.min(length, reference!.length)));
      assert.equal(main!.length, length);
      assert.equal(stats, output.length ? "n:1 Y:1.000000 U:1.000000 V:1.000000 All:1.000000 (inf)\n" : "");
      assert.equal(budget.getStats().currentMemoryBytes, output === main ? 0 : output.length * 8);
    }
  }
});

it("rejects unsupported options and incompatible frames before writing statistics", async () => {
  const input = frame();
  for (const [reference, argument, message] of [
    [[], "f=/stats", "matching frame counts"],
    [[input], "eof_action=invalid", "unsupported eof_action"],
    [[input], "shortest=2", "invalid shortest"],
    [[frame(64, 32)], "f=/stats", "matching dimensions"],
    [[{ ...input, ptsSeconds: 1 }], "f=/stats", "matching timestamps"],
    [[{ ...input, durationSeconds: 1 }], "f=/stats", "matching timestamps"],
    [[{ ...input, native: { ...input.native, format: 8 } }], "f=/stats", "YUV444P"],
    [[{ ...input, native: { ...input.native, rgba: new Uint8Array(0) } }], "f=/stats", "YUV444P"],
    [[input], "unknown=1", "unsupported option"],
    [[input], "stats_file=", "must not be empty"]
  ] as const) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(ssim([input], [...reference], argument, budget, async () => {
      assert.fail("invalid input must not write statistics");
    }), error => error instanceof Error && error.message.includes(message));
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const small = frame(7, 8);
  await assert.rejects(ssim([small], [small], "", new MediaBudgetTracker(), async () => {}), /at least 8x8/);
});

it("reserves scratch, rows and shortened output references and releases them on failure", async () => {
  const input = frame(8, 8);
  for (const limits of [{ maxMemoryBytes: 1 }, { maxMemoryBytes: 87 }, { maxMemoryBytes: 1500 }, { maxMemoryBytes: 2072 }, { maxOutputBytes: 70 }, {}]) {
    const budget = new MediaBudgetTracker(limits);
    const reason = new Error("sink failed");
    await assert.rejects(ssim([input, input, input], [input, input], "f=/stats:shortest=1", budget,
      async () => { throw reason; }), error => Object.keys(limits).length ?
      error instanceof Error && error.message.includes(Object.keys(limits)[0]!) : error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("meters sample work and releases accumulated rows on CPU failure", async () => {
  const input = frame();
  for (const stop of [2, 4, 6, 10]) {
    let checks = 0;
    const reason = new Error("stop SSIM work");
    const budget = new MediaBudgetTracker();
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(ssim([input, input], [input, input], "f=/stats", budget, async () => {
      assert.fail("interrupted processing must not write statistics");
    }), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("yields for cancellation during sample processing", async () => {
  const input = frame(512, 512), controller = new AbortController();
  const reason = new Error("stop SSIM");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(ssim([input], [input], "f=/stats", budget, async () => {
    assert.fail("cancelled processing must not write statistics");
  }, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("bounds scratch memory to two block rows without copying frame pixels", async () => {
  const main = [frame()];
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 24 + 128 / 4 * 32 });
  assert.equal(await ssim(main, main, "", budget, async () => assert.fail("no report requested")), main);
  assert.equal(budget.getStats().peakMemoryBytes, 24 + 128 / 4 * 32);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
it("passes identical frames through without copies and bounds scratch to two block rows", async () => {
  const input = frame(8, 8), main = [input];
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 88 });
  assert.equal(await ssim(main, main, "", budget, async () => assert.fail("no report requested")), main);
  assert.equal(budget.getStats().peakMemoryBytes, 88);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  let stats = "";
  input.native.pixels.fill(0);
  await ssim(main, main, "f=/stats", new MediaBudgetTracker(), async (_file, text) => { stats = text; });
  assert.equal(stats, "n:1 Y:1.000000 U:1.000000 V:1.000000 All:1.000000 (inf)\n");
});

it("rejects planes too small for an SSIM window", async () => {
  const input = frame(7, 8);
  await assert.rejects(ssim([input], [input], "f=/stats", new MediaBudgetTracker(), async () => {
    assert.fail("must not write statistics");
  }), /at least 8x8/);
});
