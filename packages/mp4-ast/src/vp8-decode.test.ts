import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv } from "./containers/mkv.js";
import { MediaBudgetTracker } from "./types.js";
import { decodeVp8Samples } from "./vp8.js";

const input = readFileSync(new URL("./fixtures/vp8-field-normal.mkv", import.meta.url));

it("retains VP8 sample timing and offsets while releasing decoder scratch on cancellation", () => {
  const track = parseMkv(input).tracks[0]!;
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const frames = decodeVp8Samples(track.samples, track.width!, track.height!, track.timescale, budget, controller.signal);
  const first = frames.next().value!;
  const sample = track.samples[0]!;
  assert.deepEqual([first.width, first.height, first.ptsSeconds, first.durationSeconds, first.keyframe, first.offset],
    [64, 32, sample.pts / track.timescale, sample.duration / track.timescale, sample.isKeyframe, sample.offset]);
  const retained = first.data.byteLength + first.native!.pixels.byteLength;
  assert.ok(budget.getStats().currentMemoryBytes > retained);
  const reason = new Error("stop after first VP8 picture");
  controller.abort(reason);
  assert.throws(() => frames.next(), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
});
