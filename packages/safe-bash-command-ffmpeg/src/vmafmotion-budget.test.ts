import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { vmafmotion } from "./vmafmotion.js";

function frame(width = 128, height = 128) {
  const pixels = Uint8Array.from({ length: width * height }, (_, p) => p % 256);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 0, fullRange: 1 } };
}

async function collect(frames: ReturnType<typeof vmafmotion>) {
  const output = [];
  for await (const frame of frames) output.push(frame);
  return output;
}

const quiet = { logLevel: 0, async write() {} };

it("retains pixels and clocks using one blurred frame, one row, and per-frame metadata", async () => {
  const input = frame();
  const bytes = 2 * (128 * 128 + 128);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes + 512 });
  const output = await collect(vmafmotion([input, input], "", "gray", budget, quiet));
  for (const value of output) {
    assert.equal(value.data, input.data);
    assert.equal(value.native, input.native);
    assert.equal(value.ptsSeconds, input.ptsSeconds);
    assert.equal(value.durationSeconds, input.durationSeconds);
    assert.equal(value.filterMetadata?.["lavfi.vmafmotion.score"], "0.00");
  }
  assert.equal(budget.getStats().peakMemoryBytes, bytes + 512);
  assert.equal(budget.getStats().currentMemoryBytes, 512);
});

it("charges retained state and metadata before allocation", async () => {
  const bytes = 2 * (128 * 128 + 128);
  for (const maxMemoryBytes of [bytes - 1, bytes + 300]) {
    await assert.rejects(collect(vmafmotion([frame(), frame()], "", "gray",
      new MediaBudgetTracker({ maxMemoryBytes }), quiet)), { limitName: "maxMemoryBytes" });
  }
});

it("checks convolution work and preserves budget failures without a success summary", async () => {
  for (const stop of [2, 3, 5, 7, 9]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("stop motion work");
    let checks = 0, writes = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(collect(vmafmotion([frame()], "", "gray", budget,
      { logLevel: 32, async write() { writes++; } })), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.equal(writes, 0);
  }
});

it("cooperatively cancels pixel work and releases the blurred frame", async () => {
  const controller = new AbortController();
  const reason = new Error("stop vmafmotion");
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(collect(vmafmotion([frame(512, 512)], "", "gray", budget, quiet, controller.signal)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("releases scratch state on early close and propagates summary sink errors", async () => {
  for (const reject of [false, true]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("diagnostic sink failed");
    const frames = vmafmotion([frame(), frame()], "", "gray", budget,
      { logLevel: 32, async write() { if (reject) throw reason; } });
    await frames.next();
    if (reject) await assert.rejects(frames.return(undefined), error => error === reason);
    else await frames.return(undefined);
    assert.equal(budget.getStats().currentMemoryBytes, 256);
  }
});

it("rejects dimension changes and unsupported pixels without a partial summary", async () => {
  const { native: ignoredNative, ...rgba } = frame();
  for (const input of [[frame(), frame(4, 4)], [rgba]]) {
    let writes = 0;
    await assert.rejects(collect(vmafmotion(input, "", "rgb24", new MediaBudgetTracker(),
      { logLevel: 32, async write() { writes++; } })), /vmafmotion:/);
    assert.equal(writes, 0);
  }
});
