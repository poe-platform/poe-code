import assert from "node:assert/strict";
import { it } from "node:test";
import { aiffAst, probeWavSource, probeWavStream, wavAst } from "./index.js";

// 4113 silent PCM24 samples at 8 kHz, including the final RIFF/AIFF pad byte.
// FFmpeg 7.0.2 reports only duration/duration_time on decoded frames.
for (const [format, header, packetSamples] of [
  ["wav", "524946465830000057415645666d74201000000001000100401f0000c05d0000030018006461746133300000", 512],
  ["aiff", "464f524d0000306241494646434f4d4d000000120001000010110018400bfa0000000000000053534e440000303b0000000000000000", 1365]
] as const) for (const route of format === "wav" ? ["buffer", "source", "stream"] : ["buffer"]) {
  it(`reports modern ${format} frame durations through ${route} without changing packet metadata`, async () => {
    const offset = header.length / 2;
    const bytes = Buffer.alloc(offset + 4113 * 3 + 1);
    bytes.set(Buffer.from(header, "hex"));
    const options = { showFrames: true, showPackets: true, limits: { maxMemoryBytes: 0 } };
    const result = route === "source"
      ? await probeWavSource({ size: bytes.length, async read(start, length) { return bytes.subarray(start, start + length); } }, options)
      : route === "stream"
        ? await probeWavStream((async function* () {
          for (let start = 0; start < bytes.length; start += 509) yield bytes.subarray(start, start + 509);
        })(), options)
        : (format === "wav" ? wavAst() : aiffAst()).probe(bytes, options);
    const expected = Array.from({ length: Math.ceil(4113 / packetSamples) }, (_, index) => {
      const pts = index * packetSamples, duration = Math.min(packetSamples, 4113 - pts);
      return [pts, (pts / 8000).toFixed(6), duration, (duration / 8000).toFixed(6), String(offset + pts * 3), String(duration * 3)];
    });
    const frames = [...result.frames!];
    assert.deepEqual(frames.map(frame => [frame.pts, frame.pts_time, frame.duration, frame.duration_time, frame.pkt_pos, frame.pkt_size]), expected);
    assert.deepEqual([...result.packets!].map(packet => [packet.pts, packet.pts_time, packet.duration, packet.duration_time, packet.pos, packet.size]), expected);
    assert.equal(result.streams[0]!.nb_read_frames, format === "wav" ? undefined : String(expected.length));
    assert.equal(result.streams[0]!.nb_read_packets, format === "wav" ? undefined : String(expected.length));
    for (const frame of frames) {
      assert.equal(frame.pkt_dts, frame.pts);
      assert.equal(frame.pkt_dts_time, frame.pts_time);
      assert.equal(frame.best_effort_timestamp, frame.pts);
      assert.equal(frame.best_effort_timestamp_time, frame.pts_time);
      assert.equal(frame.nb_samples, frame.duration);
      assert.equal(Object.hasOwn(frame, "pkt_duration"), false);
      assert.equal(Object.hasOwn(frame, "pkt_duration_time"), false);
    }
  });
}
