import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseFlv, probeFlv } from "./index.js";
import fixtures from "./fixtures/flv1-duration.json" with { type: "json" };

// Recorded FFprobe 7.0.2 packet and clock projections for three FLV1 frames.
for (const { fps, hex, packets, clock } of fixtures) {
  it(`omits inferred FLV1 durations at ${fps} fps while retaining timestamps and sizes`, () => {
    const bytes = Buffer.from(hex, "hex");
    const result = probeFlv(bytes, { showPackets: true, showFrames: true });
    assert.deepEqual(result.packets!.map(({ stream_index, pts, dts, size, pos }) =>
      ({ stream_index, pts, dts, size, pos })), packets);
    assert.deepEqual(result.packets!.flatMap((packet, index) => [
      { type: "packet", pts_time: packet.pts_time, dts_time: packet.dts_time },
      { type: "frame", pts_time: result.frames![index]!.pts_time }
    ]), clock);
    assert.equal(result.streams[0]!.time_base, "1/1000");
    for (const record of [...result.packets!, ...result.frames!]) {
      assert.deepEqual(Object.entries(record).filter(([key, value]) =>
        ["duration", "duration_time", "pkt_duration", "pkt_duration_time"].includes(key) && value !== undefined),
      [], "reports must not expose playback duration estimates");
    }
    assert.deepEqual(parseFlv(bytes).tracks[0]!.samples.map(sample => sample.duration),
      fps === 5 ? [200, 200, 33] : [167, 166, 33]);
    assert.deepEqual(bytes, Buffer.from(hex, "hex"));
  });
}

it("retains audio durations in mixed MP3/FLV1 reports", () => {
  const bytes = readFileSync(new URL("./fixtures/mp3.flv", import.meta.url));
  const result = probeFlv(bytes, { showPackets: true, showFrames: true });
  const audio = parseFlv(bytes).tracks.find(track => track.type === "audio")!;
  const durations = audio.samples.map(sample => [sample.duration, (sample.duration / audio.timescale).toFixed(6)]);
  assert.equal(durations.length, 78);
  assert.deepEqual(result.packets!.filter(packet => packet.codec_type === "audio")
    .map(packet => [packet.duration, packet.duration_time]), durations);
  assert.deepEqual(result.frames!.filter(frame => frame.media_type === "audio")
    .map(frame => [frame.pkt_duration, frame.pkt_duration_time]), durations);
});
