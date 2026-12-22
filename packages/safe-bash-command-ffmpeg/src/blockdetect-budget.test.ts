import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { blockdetect } from "./blockdetect.js";

function frame(width = 128, height = 128) {
  const pixels = Uint8Array.from({ length: width * height }, (_, p) => p % 256);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 0, fullRange: 1 } };
}

async function collect(frames: ReturnType<typeof blockdetect>) {
  const output = [];
  for await (const frame of frames) output.push(frame);
  return output;
}

const quiet = { logLevel: 0, async write() {} };

it("retains pixels and clocks using only row/column totals and per-frame metadata", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4 * 256 + 512 });
  const output = await collect(blockdetect([input, input], "", "gray", budget, quiet));
  for (const value of output) {
    assert.equal(value.data, input.data);
    assert.equal(value.native, input.native);
    assert.equal(value.ptsSeconds, input.ptsSeconds);
    assert.equal(value.durationSeconds, input.durationSeconds);
  }
  assert.equal(budget.getStats().peakMemoryBytes, 4 * 256 + 512);
  assert.equal(budget.getStats().currentMemoryBytes, 512);
});

it("charges totals and retained metadata before allocation", async () => {
  for (const maxMemoryBytes of [4 * 256 - 1, 4 * 256 + 300]) {
    await assert.rejects(collect(blockdetect([frame(), frame()], "", "gray",
      new MediaBudgetTracker({ maxMemoryBytes }), quiet)), { limitName: "maxMemoryBytes" });
  }
});

it("checks pixel and period work and preserves failures without reporting success", async () => {
  for (const stop of [2, 3, 5, 7, 9]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("stop detector work");
    let checks = 0, writes = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(collect(blockdetect([frame()], "", "gray", budget,
      { logLevel: 32, async write() { writes++; } })), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.equal(writes, 0);
  }
});

it("cooperatively cancels pixel work and releases retained totals", async () => {
  const controller = new AbortController();
  const reason = new Error("stop blockdetect");
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(collect(blockdetect([frame(512, 512)], "", "gray", budget, quiet, controller.signal)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("releases totals on early close and propagates summary sink errors", async () => {
  for (const reject of [false, true]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("diagnostic sink failed");
    const frames = blockdetect([frame(), frame()], "", "gray", budget,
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
    await assert.rejects(collect(blockdetect(input, "", "rgb24", new MediaBudgetTracker(),
      { logLevel: 32, async write() { writes++; } })), /blockdetect:/);
    assert.equal(writes, 0);
  }
});

it("allows cancellation between tiny frames with no gradient work", async () => {
  const controller = new AbortController();
  const reason = new Error("stop tiny frames");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    const input = frame(1, 1);
    await assert.rejects(collect(blockdetect(Array(10000).fill(input), "", "gray",
      new MediaBudgetTracker(), quiet, controller.signal)), error => error === reason);
  } finally {
    clearTimeout(timer);
  }
});

it("bounds cumulative diagnostics across frames and the final summary", async () => {
  for (const maxOutputBytes of [40, 80]) {
    const budget = new MediaBudgetTracker({ maxOutputBytes });
    let written = 0;
    await assert.rejects(collect(blockdetect([frame(1, 1), frame(1, 1)], "", "gray", budget,
      { logLevel: 40, async write(text) { written += text.length; } })), { limitName: "maxOutputBytes" });
    assert.ok(written <= maxOutputBytes);
  }
});

it("releases rejected scratch and metadata allocations", async () => {
  for (const maxMemoryBytes of [1023, 1024 + 255]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(collect(blockdetect([frame()], "", "gray", budget, quiet)), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("bounds and cooperatively cancels selected chroma plane work", async () => {
  const input = frame(512, 512);
  input.native.format = 5;
  input.native.pixels = new Uint8Array(512 * 512 * 3);
  const limited = new MediaBudgetTracker({ maxMemoryBytes: 4095 });
  await assert.rejects(collect(blockdetect([input], "6:6:2", "yuv444p", limited, quiet)), { limitName: "maxMemoryBytes" });
  assert.equal(limited.getStats().currentMemoryBytes, 0);
  const controller = new AbortController();
  const reason = new Error("stop chroma period search");
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(collect(blockdetect([input], "6:6:2", "yuv444p", budget, quiet, controller.signal)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
