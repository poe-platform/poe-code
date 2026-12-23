import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { parseAvi, probeAvi } from "./containers/avi.js";

// Recorded FFprobe 7.0.2: three BGR24 pictures, 16x16 at 5 fps and 32x16 at 6 fps.
for (const [fixture, rate, times] of [
  [0, 5, ["0.000000", "0.200000", "0.400000"]],
  [1, 6, ["0.000000", "0.166667", "0.333333"]]
] as const) {
  it(`reports AVI video packet and frame ticks at ${rate} fps without changing playback`, () => {
    const bytes = gunzipSync(readFileSync(new URL(`./fixtures/bgr-clock-${fixture}.avi.gz`, import.meta.url)));
    const before = Buffer.from(bytes);
    const probe = probeAvi(bytes, { showPackets: true, showFrames: true });
    assert.equal(probe.streams[0]!.time_base, `1/${rate}`);
    assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.dts, packet.duration]),
      [[0, 0, 1], [1, 1, 1], [2, 2, 1]]);
    assert.deepEqual(probe.frames!.map(frame => [frame.pts, frame.pkt_dts, frame.best_effort_timestamp, frame.duration]),
      [[0, 0, 0, 1], [1, 1, 1, 1], [2, 2, 2, 1]]);
    assert.deepEqual(probe.packets!.map(packet => [packet.pts_time, packet.dts_time, packet.duration_time]),
      times.map(time => [time, time, times[1]]));
    assert.deepEqual(probe.frames!.map(frame => [frame.pts_time, frame.pkt_dts_time, frame.duration_time, frame.pkt_duration]),
      times.map(time => [time, time, times[1], undefined]));
    const track = parseAvi(bytes).tracks[0]!;
    assert.equal(track.timescale, 90000);
    assert.deepEqual(track.samples.map(sample => [sample.pts, sample.dts, sample.duration]),
      [0, 1, 2].map(tick => [tick * 90000 / rate, tick * 90000 / rate, 90000 / rate]));
    assert.deepEqual(bytes, before);
  });
}

it("uses whole AVI ticks for a non-unit scale and a rounded playback clock", () => {
  const bytes = gunzipSync(readFileSync(new URL("./fixtures/bgr-clock-0.avi.gz", import.meta.url)));
  const header = bytes.indexOf("strh") + 8;
  bytes.writeUInt32LE(1001, header + 20);
  bytes.writeUInt32LE(24000, header + 24);
  const probe = probeAvi(bytes, { showPackets: true, showFrames: true });
  assert.equal(probe.streams[0]!.time_base, "1001/24000");
  assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.dts, packet.duration]),
    [[0, 0, 1], [1, 1, 1], [2, 2, 1]]);
  assert.deepEqual(probe.frames!.map(frame => [frame.pts, frame.duration]), [[0, 1], [1, 1], [2, 1]]);
  assert.equal(parseAvi(bytes).tracks[0]!.samples[0]!.duration, 3754);
});

it("retains multiple AVI ticks when empty chunks extend a video packet", () => {
  const bytes = readFileSync(new URL("./fixtures/vp9.avi", import.meta.url));
  const probe = probeAvi(bytes, { showPackets: true, showFrames: true });
  assert.equal(probe.streams[0]!.time_base, "1/24");
  assert.deepEqual(probe.packets!.slice(0, 3).map(packet => [packet.pts, packet.duration]),
    [[0, 2], [2, 2], [4, 2]]);
  assert.deepEqual(probe.frames!.slice(0, 3).map(frame => [frame.pts, frame.duration]),
    [[0, 2], [2, 2], [4, 2]]);
});
