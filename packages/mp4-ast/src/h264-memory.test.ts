import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv } from "./containers/mkv.js";
import { parseMp4, sliceMp4 } from "./mp4.js";
import { MediaBudgetTracker } from "./types.js";

// Five 32x24 libx264 pictures with B frames, also stream-copied to MP4 by FFmpeg 7.0.2.
const pixelsPerFrame = 32 * 24;
const frameBytes = pixelsPerFrame * 4 + pixelsPerFrame * 3 / 2;
for (const [format, parse, fixture] of [
  ["Matroska", parseMkv, "h264-b-frames.mkv"],
  ["MP4", parseMp4, "h264-memory.mp4"]
] as const) {
  const bytes = readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url));
  const probeBudget = new MediaBudgetTracker();
  parse(bytes, { budget: probeBudget, decodeFrames: false, decodeAudio: false });
  const containerBytes = probeBudget.getStats().currentMemoryBytes;

  for (const allowance of [1, frameBytes - 1, frameBytes * 5 - 1]) {
    it(`${format} admits both pixel copies before allocation with ${allowance} available bytes`, t => {
      const budget = new MediaBudgetTracker({ maxMemoryBytes: 17 + containerBytes + allowance });
      budget.allocateMemory(17);
      const slice = Uint8Array.prototype.slice;
      let copies = 0;
      t.mock.method(Uint8Array.prototype, "slice", function (this: Uint8Array, start?: number, end?: number) {
        if (this.byteLength > 1024 * 1024) {
          copies++;
          assert.ok(budget.getStats().currentMemoryBytes <= budget.limits.maxMemoryBytes!);
        }
        return slice.call(this, start, end);
      });
      assert.throws(() => parse(bytes, { budget, decodeFrames: true, decodeAudio: false }), /maxMemoryBytes/);
      assert.equal(copies, allowance < frameBytes ? 0 : 8);
      assert.equal(budget.getStats().currentMemoryBytes, 17, "failed parse releases only its own allocations");
    });
  }

  it(`${format} retains RGBA and native planes, including delayed B frames, across inputs`, () => {
    const retainedBytes = containerBytes + 5 * frameBytes;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 17 + retainedBytes * 2 });
    budget.allocateMemory(17);
    const first = parse(bytes, { budget, decodeFrames: true, decodeAudio: false });
    const frames = first.tracks[0]!.decodedVideoFrames!;
    assert.equal(budget.getStats().currentMemoryBytes, 17 + retainedBytes);
    assert.equal(budget.getStats().decodedFrames, 5);
    assert.equal(frames.length, 5);
    assert.ok(frames.every((frame, i) => i === 0 || frame.ptsSeconds > frames[i - 1]!.ptsSeconds));
    for (const frame of frames) {
      assert.equal(frame.data.byteLength, 3072);
      assert.equal(frame.native!.pixels.byteLength, 1152);
      assert.equal(frame.native!.rgba, frame.data, "RGBA alias is charged only once");
    }
    // Independently decoded native YUV420P, including display reordering.
    assert.equal(createHash("sha256").update(Buffer.concat(frames.map(frame => frame.native!.pixels))).digest("hex"),
      "fe98ed00259f4b282b5a7244cc74b95643ff2fa85a030141909762d9f9cb5204");
    parse(bytes, { budget, decodeFrames: true, decodeAudio: false });
    assert.equal(budget.getStats().currentMemoryBytes, 17 + 2 * retainedBytes);
    assert.throws(() => parse(bytes, { budget, decodeFrames: true, decodeAudio: false }), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 17 + 2 * retainedBytes);
  });

  for (const limits of [{ maxFrames: 4 }, { maxPixelsPerFrame: pixelsPerFrame - 1 }]) {
    it(`${format} preserves ${Object.keys(limits)[0]} checks and rolls back pixel reservations`, () => {
      const budget = new MediaBudgetTracker(limits);
      budget.allocateMemory(17);
      assert.throws(() => parse(bytes, { budget, decodeFrames: true, decodeAudio: false }), /Resource limit exceeded/);
      assert.equal(budget.getStats().currentMemoryBytes, 17);
    });
  }

  it(`${format} skips decoded pixel admission for probes and stream copies`, () => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: containerBytes, maxFrames: 0 });
    const doc = parse(bytes, { budget, decodeFrames: false, decodeAudio: false });
    assert.equal(doc.tracks[0]!.decodedVideoFrames, undefined);
    assert.equal(budget.getStats().currentMemoryBytes, containerBytes);
    assert.equal(budget.getStats().decodedFrames, 0);
  });
}

it("releases temporary H.264 frames during non-keyframe promotion, including early disposal", () => {
  const bytes = readFileSync(new URL("./fixtures/h264-memory.mp4", import.meta.url));
  const doc = parseMp4(bytes);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 17 + frameBytes });
  budget.allocateMemory(17);
  const sliced = sliceMp4(doc, { startSeconds: 0.2, useEditList: false, budget });
  assert.equal(sliced.tracks[0]!.samples[0]!.data[4]! & 31, 5, "cut starts with a promoted IDR");
  assert.ok(budget.getStats().decodedFrames > 1);
  assert.equal(budget.getStats().peakMemoryBytes, 17 + frameBytes);
  assert.equal(budget.getStats().currentMemoryBytes, 17);
  const denied = new MediaBudgetTracker({ maxMemoryBytes: 17 + frameBytes - 1 });
  denied.allocateMemory(17);
  assert.throws(() => sliceMp4(doc, { startSeconds: 0.2, useEditList: false, budget: denied }), /maxMemoryBytes/);
  assert.equal(denied.getStats().currentMemoryBytes, 17);
});
