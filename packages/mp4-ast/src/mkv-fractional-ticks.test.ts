import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { parseMkv, serializeMkv } from "./containers/mkv.js";
import { MediaBudgetTracker } from "./types.js";
import { decodeVp8Samples } from "./vp8.js";
import { decodeVp9Samples } from "./vp9.js";
import fixtures from "./fixtures/webm-fractional-ticks.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: testsrc2=size=16x16:rate=<rate>, three frames,
// libvpx/libvpx-vp9 -threads 1 -f webm; decoded with -pix_fmt yuv420p -f rawvideo.
for (const fixture of fixtures) {
  it(`decodes ${fixture.codec} at ${fixture.rate} fps with integer packet ticks`, () => {
    const document = parseMkv(new Uint8Array(inflateSync(Buffer.from(fixture.input, "base64"))));
    const track = document.tracks[0]!;
    const decode = fixture.codec === "vp8" ? decodeVp8Samples : decodeVp9Samples;
    const budget = new MediaBudgetTracker();
    const frames = [...decode(track.samples, track.width!, track.height!, track.timescale, budget)];
    assert.deepEqual(Buffer.concat(frames.map(frame => frame.native!.pixels)), inflateSync(Buffer.from(fixture.yuv420p, "base64")));
    assert.equal(track.timescale, 1000);
    assert.deepEqual(track.samples.map(sample => [sample.pts, sample.dts, sample.duration]),
      fixture.pts.map(pts => [pts, pts, fixture.duration]));
    assert.deepEqual(frames.map(frame => [frame.ptsSeconds, frame.durationSeconds]),
      fixture.pts.map(pts => [pts / 1000, fixture.duration / 1000]));
    assert.equal(budget.getStats().currentMemoryBytes,
      frames.reduce((bytes, frame) => bytes + frame.data.byteLength + frame.native!.pixels.byteLength, 0));

    const copied = parseMkv(serializeMkv(document)).tracks[0]!;
    assert.equal(track.defaultDurationNs, fixture.defaultDurationNs);
    assert.equal(copied.defaultDurationNs, fixture.defaultDurationNs);
    assert.deepEqual(copied.samples.map(sample => [sample.pts, sample.dts, sample.duration, sample.data]),
      track.samples.map(sample => [sample.pts, sample.dts, sample.duration, sample.data]));
  });
}
