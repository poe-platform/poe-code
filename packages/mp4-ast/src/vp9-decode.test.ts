import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv } from "./containers/mkv.js";
import { MediaBudgetTracker } from "./types.js";
import { decodeVp9Samples } from "./vp9.js";

const track = parseMkv(readFileSync(new URL("./fixtures/dash-vp9.webm", import.meta.url))).tracks[0]!;

it("maps VP9 sample timing and offsets to decoded pictures", () => {
  const samples = track.samples.slice(0, 2);
  const frames = [...decodeVp9Samples(samples, track.width!, track.height!, track.timescale)];
  assert.deepEqual(frames.map(frame => [frame.width, frame.height, frame.ptsSeconds, frame.durationSeconds, frame.keyframe, frame.offset]),
    samples.map(sample => [track.width, track.height, sample.pts / track.timescale, sample.duration / track.timescale, sample.isKeyframe, sample.offset]));
  assert.ok(frames.every(frame => frame.native?.pixels.length === 64 * 48 * 1.5));
});

it("releases VP9 scratch when cancellation stops the next packet", () => {
  const controller = new AbortController();
  const budget = new MediaBudgetTracker();
  const frames = decodeVp9Samples(track.samples, track.width!, track.height!, track.timescale, budget, controller.signal);
  const frame = frames.next().value!;
  const retained = frame.data.length + frame.native!.pixels.length;
  assert.ok(budget.getStats().currentMemoryBytes > retained);
  const reason = new Error("cancel VP9");
  controller.abort(reason);
  assert.throws(() => frames.next(), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
});
