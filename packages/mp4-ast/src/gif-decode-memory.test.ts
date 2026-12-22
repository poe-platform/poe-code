import assert from "node:assert/strict";
import { it } from "node:test";
import { gifAst } from "./containers/adapters.js";
import { MediaBudgetTracker } from "./types.js";
import { concatMp4 } from "./mp4.js";

// Three 4x4 solid frames: red, green, blue; delays 0.1, 0.9, 0.1 seconds.
const gif = Buffer.from("47494638396104000400f00000ff000000000021ff0b4e45545343415045322e30030102000021f904000a0000002c0000000004000400000204848f09050021f904005a0000002c0000000004000400800080000000000204848f09050021f904000a0000002c0000000004000400800000ff0000000204848f0905003b", "hex");

for (const maxMemoryBytes of [1, 191]) {
  it(`rejects GIF decoding before pixel allocation with ${maxMemoryBytes} bytes`, t => {
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, { construct(target, args) {
      if (typeof args[0] === "number" && args[0] >= 64) assert.fail("pixels allocated before admission");
      return Reflect.construct(target, args);
    } }));
    assert.throws(() => gifAst().parse(gif, { limits: { maxMemoryBytes } }), /maxMemoryBytes/);
  });
}

it("retains GIF pixels and frame metrics in the shared budget without charging packet views", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4096 });
  budget.allocateMemory(17);
  const doc = gifAst().parse(gif, { budget });
  const track = doc.tracks[0]!;
  assert.equal(budget.getStats().currentMemoryBytes, 17 + 192);
  assert.ok(budget.getStats().peakMemoryBytes >= 17 + 192);
  assert.equal(budget.getStats().decodedFrames, 3);
  assert.deepEqual(track.decodedVideoFrames!.map(frame => [frame.ptsSeconds, frame.durationSeconds]), [[0, .1], [.1, .9], [1, .1]]);
  assert.deepEqual(track.decodedVideoFrames!.map(frame => Array.from(frame.data)),
    [[255, 0, 0, 255], [0, 128, 0, 255], [0, 0, 255, 255]].map(pixel => Array(16).fill(pixel).flat()));
  assert.ok(track.samples.every(sample => sample.data.buffer === gif.buffer));
  gifAst().parse(gif, { budget });
  assert.equal(budget.getStats().currentMemoryBytes, 17 + 384);
  assert.equal(budget.getStats().decodedFrames, 6);
});

it("skips GIF pixel admission and frame metrics when decoding is disabled", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 0, maxFrames: 0 });
  const doc = gifAst().parse(gif, { budget, decodeFrames: false });
  assert.equal(doc.tracks[0]!.decodedVideoFrames, undefined);
  assert.equal(doc.tracks[0]!.samples.length, 3);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
  assert.equal(budget.getStats().decodedFrames, 0);
});

it("releases failed GIF decode reservations without releasing other inputs", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4096 });
  budget.allocateMemory(17);
  const invalid = Buffer.from(gif);
  invalid[10] = 0; // Remove the global palette while keeping structurally valid blocks.
  const bytes = Buffer.concat([invalid.subarray(0, 13), invalid.subarray(19)]);
  assert.throws(() => gifAst().parse(bytes, { budget }), /colormap/);
  assert.equal(budget.getStats().currentMemoryBytes, 17);
});

it("rolls back denied GIF reservations in a shared budget", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 100 });
  budget.allocateMemory(17);
  assert.throws(() => gifAst().parse(gif, { budget }), /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 17);
});

for (const copies of [1, 2]) {
  it(`keeps ${copies} bounded GIF passes in one retained pixel allocation`, () => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 320, maxFrames: 3 });
    const doc = gifAst().parse(gif, { budget });
    const replay = concatMp4(Array(copies).fill(doc), { budget });
    const frames = replay.tracks[0]!.decodedVideoFrames!;
    assert.equal(frames.length, copies * 3);
    assert.equal(replay.durationSeconds, copies * 1.1);
    for (let index = 0; index < frames.length; index++) {
      const original = doc.tracks[0]!.decodedVideoFrames![index % 3]!;
      assert.equal(frames[index]!.data, original.data);
      assert.equal(frames[index]!.ptsSeconds, original.ptsSeconds + Math.floor(index / 3) * 1.1);
      assert.equal(frames[index]!.durationSeconds, original.durationSeconds);
    }
    assert.equal(budget.getStats().currentMemoryBytes, 192);
    assert.equal(budget.getStats().decodedFrames, 3);
  });
}
