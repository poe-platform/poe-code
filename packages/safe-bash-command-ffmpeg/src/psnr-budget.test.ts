import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { psnr } from "./psnr.js";

function frame(width = 128, height = 64) {
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 256);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
}

it("averages squared errors over every sample, including unchanged planes", async () => {
  const main = [frame(2, 1)], reference = [frame(2, 1)];
  main[0]!.native.pixels.set([0, 2, 3, 3, 255, 1]);
  reference[0]!.native.pixels.set([0, 0, 0, 0, 255, 1]);
  let stats = "";
  const budget = new MediaBudgetTracker();
  assert.equal(await psnr(main, reference, "stats_file=/stats", budget, async (file, text) => {
    assert.equal(file, "/stats"); stats = text;
  }), main);
  assert.equal(stats, "n:1 mse_avg:3.67 mse_y:2.00 mse_u:9.00 mse_v:0.00 psnr_avg:42.49 psnr_y:45.12 psnr_u:38.59 psnr_v:inf \n");
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("rejects mismatched streams and unsupported formats before writing statistics", async () => {
  const main = frame();
  for (const [reference, argument, message] of [
    [[], "f=/stats", "matching frame counts"],
    [[], "f=/stats:eof_action=repeat", "matching frame counts"],
    [[main], "eof_action=invalid", "unsupported eof_action"],
    [[frame(64, 32)], "f=/stats", "matching dimensions"],
    [[{ ...main, ptsSeconds: 1 }], "f=/stats", "matching timestamps"],
    [[{ ...main, durationSeconds: 1 }], "f=/stats", "matching timestamps"],
    [[{ ...main, native: { ...main.native, format: 8 } }], "f=/stats", "YUV444P"],
    [[{ ...main, native: { ...main.native, rgba: new Uint8Array(0) } }], "f=/stats", "YUV444P"],
    [[main], "unknown=1", "unsupported option"],
    [[main], "stats_file=", "must not be empty"]
  ] as const) {
    await assert.rejects(psnr([main], [...reference], argument, new MediaBudgetTracker(), async () => {
      assert.fail("invalid input must not write statistics");
    }), error => error instanceof Error && error.message.includes(message));
  }
});

it("reserves report memory before allocation and releases it on limit or sink failures", async () => {
  const input = frame(2, 1);
  for (const limits of [{ maxMemoryBytes: 1 }, { maxMemoryBytes: 1500 }, { maxOutputBytes: 150 }, {}]) {
    const budget = new MediaBudgetTracker(limits);
    const reason = new Error("sink failed");
    await assert.rejects(psnr([input, input], [input, input], "f=/stats", budget, async () => { throw reason; }),
      error => Object.keys(limits).length ? error instanceof Error && error.message.includes(Object.keys(limits)[0]!) : error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("meters samples in each plane and releases accumulated rows on CPU failure", async () => {
  const input = frame();
  for (const stop of [2, 4, 6, 9]) {
    let checks = 0;
    const reason = new Error("stop PSNR work");
    const budget = new MediaBudgetTracker();
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(psnr([input, input], [input, input], "f=/stats", budget, async () => {
      assert.fail("interrupted processing must not write statistics");
    }), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("yields for cancellation during sample processing", async () => {
  const input = frame(512, 512), controller = new AbortController();
  const reason = new Error("stop PSNR");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(psnr([input], [input], "f=/stats", budget, async () => {
    assert.fail("cancelled processing must not write statistics");
  }, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("reuses the last reference without copying or changing its timestamp", async () => {
  const input = frame(2, 1);
  const main = Array.from({ length: 4 }, (_, index) => ({ ...input, ptsSeconds: index / 4 }));
  const reference = [frame(2, 1), { ...frame(2, 1), ptsSeconds: 0.25 }];
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 24 });
  assert.equal(await psnr(main, reference, "eof_action=repeat", budget, async () => assert.fail("no report requested")), main);
  assert.deepEqual(reference.map(frame => frame.ptsSeconds), [0, 0.25]);
  assert.equal(budget.getStats().peakMemoryBytes, 24);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("keeps memory, output, CPU and cancellation limits active while repeating", async () => {
  const input = frame(2, 1);
  const main = Array.from({ length: 4 }, (_, index) => ({ ...input, ptsSeconds: index / 4 }));
  for (const limit of ["memory", "output", "cpu", "cancel"] as const) {
    const controller = new AbortController();
    const budget = new MediaBudgetTracker(limit === "memory" ? { maxMemoryBytes: 3100 } :
      limit === "output" ? { maxOutputBytes: 300 } : {});
    const reason = new Error("stop repeated comparison");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 10) {
        if (limit === "cpu") throw reason;
        if (limit === "cancel") controller.abort(reason);
      }
    };
    await assert.rejects(psnr(main, [input], "f=/stats:eof_action=repeat", budget,
      async () => assert.fail("interrupted processing must not write statistics"), controller.signal), error =>
      limit === "cpu" || limit === "cancel" ? error === reason : error instanceof Error &&
        error.message.includes(limit === "memory" ? "maxMemoryBytes" : "maxOutputBytes"));
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("passes main frames through without retaining stale measurements after reference EOF", async () => {
  const input = frame(2, 1);
  const main = Array.from({ length: 4 }, (_, index) => ({ ...input, ptsSeconds: index / 4 }));
  const reference = main.slice(0, 2);
  for (const argument of ["eof_action=pass", "repeatlast=0", "eof_action=repeat:repeatlast=0",
    "repeatlast=0:eof_action=repeat", "eof_action=pass:repeatlast=1"]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 24 + 2 * 1536 });
    let stats = "";
    assert.equal(await psnr(main, reference, `f=/stats:${argument}`, budget,
      async (_file, text) => { stats = text; }), main);
    assert.equal(stats, [1, 2].map(n =>
      `n:${n} mse_avg:0.00 mse_y:0.00 mse_u:0.00 mse_v:0.00 psnr_avg:inf psnr_y:inf psnr_u:inf psnr_v:inf \n`).join(""));
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks CPU and cancellation after reference EOF before writing statistics", async () => {
  const input = frame(2, 1);
  const main = Array.from({ length: 4 }, (_, index) => ({ ...input, ptsSeconds: index / 4 }));
  for (const cancel of [false, true]) {
    const controller = new AbortController(), reason = new Error("stop passthrough");
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 9) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(psnr(main, main.slice(0, 2), "f=/stats:eof_action=pass", budget,
      async () => assert.fail("interrupted passthrough must not write statistics"), controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
