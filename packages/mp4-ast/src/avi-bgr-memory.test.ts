import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseAvi, probeAvi } from "./containers/avi.js";
import { MediaBudgetTracker, MediaLimitExceededError } from "./types.js";

// Four 3x2 BGR24 frames with padded rows; 24 retained RGBA bytes per frame.
const input = readFileSync(new URL("./fixtures/bgr24.avi", import.meta.url));

it("admits AVI BGR pixels before allocating them with a memory-only limit", t => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args) {
      assert.notEqual(args[0], 24, "RGBA allocated before memory admission");
      return Reflect.construct(target, args);
    }
  }));
  assert.throws(() => parseAvi(input, { budget }), {
    name: "MediaLimitExceededError", limitName: "maxMemoryBytes", actualValue: 24
  });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("retains exact AVI BGR pixels in the caller's shared budget without charging packet views", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 103 });
  budget.allocateMemory(7);
  const track = parseAvi(input, { budget }).tracks[0]!;
  assert.equal(budget.getStats().currentMemoryBytes, 103);
  assert.equal(budget.getStats().peakMemoryBytes, 103);
  assert.equal(budget.getStats().decodedFrames, 4);
  assert.ok(track.samples.every(sample => sample.data.buffer === input.buffer));
  for (const [index, frame] of track.decodedVideoFrames!.entries()) {
    const expected = Array.from({ length: 24 }, (_, offset) => {
      const channel = offset % 4;
      const pixel = Math.floor(offset / 4);
      const rgbOffset = index * 18 + pixel * 3 + channel;
      return channel === 3 ? 255 : (rgbOffset * 7 + 11) % 256;
    });
    assert.deepEqual(Array.from(frame.data), expected);
  }
  budget.releaseMemory(96);
  assert.equal(budget.getStats().currentMemoryBytes, 7);
});

for (const limits of [{ maxMemoryBytes: 102 }, { maxFrames: 2 }, { maxPixelsPerFrame: 5 }]) {
  it(`releases failed AVI decode reservations and preserves caller memory: ${JSON.stringify(limits)}`, () => {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(7);
    assert.throws(() => parseAvi(input, { budget }), MediaLimitExceededError);
    assert.equal(budget.getStats().currentMemoryBytes, 7);
  });
}

it("releases AVI probe frames on success and partial failure", () => {
  for (const maxMemoryBytes of [102, 103]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(7);
    if (maxMemoryBytes === 102) {
      assert.throws(() => probeAvi(input, { budget }), /maxMemoryBytes/);
    } else {
      const result = probeAvi(input, { budget, showFrames: true });
      assert.equal(result.frames!.length, 4);
      assert.equal(budget.getStats().peakMemoryBytes, 103);
    }
    assert.equal(budget.getStats().currentMemoryBytes, 7);
  }
});
