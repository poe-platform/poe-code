import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, serializeMkv } from "./containers/mkv.js";
import { MediaBudgetTracker } from "./types.js";

// FFmpeg 7.0.2: six 4-fps AVC packets, with a ten-second gap after PTS 500.
const input = readFileSync(new URL("./fixtures/mkv-timestamp-gap.mkv", import.meta.url));

it("retains H.264 packet duration across a Matroska timestamp gap", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 65536, maxCpuMs: 1000 });
  const track = parseMkv(input, { budget }).tracks[0]!;
  assert.equal(track.timescale, 1000);
  assert.equal(track.defaultDurationNs, undefined);
  assert.deepEqual(track.samples.map(sample => [sample.pts, sample.dts, sample.duration]),
    [0, 250, 500, 10750, 11000, 11250].map(pts => [pts, pts, 250]));
});

it("prefers authored Matroska default duration over H.264 codec timing", () => {
  const doc = parseMkv(input);
  const tracks = doc.tracks.map(track => ({ ...track, defaultDurationNs: 500000000 }));
  const track = parseMkv(serializeMkv({ ...doc, tracks })).tracks[0]!;
  assert.deepEqual(track.samples.map(sample => sample.duration), [500, 500, 500, 500, 500, 500]);
});
