import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { curves } from "./curves.js";

const frame = { width: 8, height: 8, data: new Uint8Array(256).fill(128),
  ptsSeconds: 0, durationSeconds: 1, keyframe: true };

it("admits plot lookup, header and buffered text before writing, and releases them on failure", async () => {
  for (const [argument, maxMemoryBytes] of [
    ["plot=/plot", 1023], ["plot=/plot", 2048], ["plot=/plot", 8192],
    ["r=0/1 1/0:plot=/plot", 15], ["r=0/1 1/0:plot=/plot", 1070]
  ] as const) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    let writes = 0;
    await assert.rejects(curves([frame], argument, budget, undefined, undefined,
      async () => { writes++; }), { limitName: "maxMemoryBytes" });
    assert.equal(writes, 0);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("releases plot buffers when virtual I/O fails", async () => {
  const budget = new MediaBudgetTracker();
  const failure = new Error("plot write failed");
  await assert.rejects(curves([frame], "plot=/plot", budget, undefined, undefined,
    async () => { throw failure; }), error => error === failure);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU and yields for cancellation while formatting the plot", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const failure = new Error("stop curve plot");
    let checks = 0, writes = 0;
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => {
      if (++checks !== 7) return;
      if (cancel) timer = setImmediate(() => controller.abort(failure));
      else throw failure;
    };
    try {
      await assert.rejects(curves([frame], "plot=/plot", budget, controller.signal, undefined,
        async () => { writes++; }), error => error === failure);
      assert.equal(writes, 0);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    } finally { clearImmediate(timer); }
  }
});

it("writes one plot for multiple frames and charges each filtered frame", async () => {
  const budget = new MediaBudgetTracker();
  let writes = 0;
  const output = await curves([frame, frame, frame], "plot=/plot", budget, undefined, undefined,
    async () => { writes++; });
  assert.equal(writes, 1);
  assert.equal(budget.getStats().decodedFrames, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 3 * frame.data.byteLength);
  for (const result of output) assert.deepEqual(result.data, frame.data);
  for (const limits of [{ maxFrames: 2 }, { maxPixelsPerFrame: 63 }]) {
    await assert.rejects(curves([frame, frame, frame], "plot=/plot", new MediaBudgetTracker(limits),
      undefined, undefined, async () => {}), { limitName: Object.keys(limits)[0] });
  }
});
