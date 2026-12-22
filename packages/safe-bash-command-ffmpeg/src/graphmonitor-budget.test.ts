import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaTrack } from "@poe-code/mp4-ast";
import { graphmonitorFrames } from "./graphmonitor.js";

const track: MediaTrack = {
  id: 1, type: "video", handlerType: "vide", language: "und", enabled: true, timescale: 1, duration: 2, codecDescriptions: [], samples: [],
  decodedVideoFrames: [0, 1].map(ptsSeconds => ({ width: 1, height: 1,
    data: new Uint8Array(4), ptsSeconds, durationSeconds: 1, keyframe: true }))
};
const expression = "graphmonitor=s=512x36:r=4:f=none";
const bytes = 512 * 36 * 4;

it("releases a refused monitor reservation without consuming the caller's memory", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes + 16 });
  budget.allocateMemory(17);
  await assert.rejects(graphmonitorFrames(track, expression, "input", budget).next(), /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 17);
});

it("streams repeated monitor frames using a single reserved raster", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes + 17 });
  budget.allocateMemory(17);
  let raster: Uint8Array | undefined;
  let frames = 0;
  for await (const frame of graphmonitorFrames(track, expression, "input", budget)) {
    raster ??= frame.data;
    assert.equal(frame.data, raster);
    assert.equal(frame.ptsSeconds, frames++ / 4);
    assert.equal(budget.getStats().currentMemoryBytes, bytes + 17);
  }
  assert.equal(frames, 5);
  assert.equal(budget.getStats().decodedFrames, 5);
  assert.equal(budget.getStats().peakMemoryBytes, bytes + 17);
  assert.equal(budget.getStats().currentMemoryBytes, 17);
});

it("charges duplicate monitor frames and releases memory at the frame limit", async () => {
  const budget = new MediaBudgetTracker({ maxFrames: 2 });
  const frames = graphmonitorFrames(track, expression, "input", budget);
  await frames.next();
  await frames.next();
  await assert.rejects(frames.next(), /maxFrames/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("releases the monitor raster when the consumer stops or cancels", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const frames = graphmonitorFrames(track, expression, "input", budget, controller.signal);
    await frames.next();
    if (cancel) {
      const reason = new Error("stop monitor");
      controller.abort(reason);
      await assert.rejects(frames.next(), error => error === reason);
    } else await frames.return(undefined);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks drawing CPU work and cooperates with cancellation", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop drawing");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 4) {
        assert.equal(budget.getStats().currentMemoryBytes, bytes);
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    await assert.rejects(graphmonitorFrames(track, expression, "input", budget, controller.signal).next(), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

for (const [option, error] of [
  ["s=0x32", "invalid size"], ["o=-0.1", "invalid opacity"], ["o=1.1", "invalid opacity"],
  ["r=0", "invalid rate"], ["m=16", "unsupported mode"], ["f=-1", "unsupported flags"],
  ["unknown=1", "unsupported option"]
]) {
  it(`rejects unsupported monitor option ${option}`, async () => {
    await assert.rejects(async () => {
      for await (const frame of graphmonitorFrames(track, `${expression}:${option}`, "source", new MediaBudgetTracker())) assert.fail(String(frame.width));
    }, reason => reason instanceof Error && reason.message.includes(error!));
  });
}

it("preserves RGB and applies opacity to both background and text", async () => {
  const pixels: Uint8Array[] = [];
  for (const opacity of [0, 0.25, 0.5, 1]) {
    for await (const frame of graphmonitorFrames(track, `${expression}:o=${opacity}`, "source", new MediaBudgetTracker())) {
      assert.ok(frame.data.some((value, i) => i % 4 !== 3 && value === 255));
      for (let i = 3; i < frame.data.length; i += 4) assert.equal(frame.data[i], Math.trunc(255 * opacity));
      pixels.push(frame.data.filter((_, i) => i % 4 !== 3));
      break;
    }
  }
  for (const rgb of pixels) assert.deepEqual(rgb, pixels[0]);
});
