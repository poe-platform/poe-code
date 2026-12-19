import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseFlv, probeFlv } from "./index.js";

// Recorded FFprobe 5.1.4 frame=nb_samples results for the retained FLV fixtures.
for (const [file, count, samples, duration] of [
  ["aac-lc.flv", 88, 1024, 23],
  ["mp3.flv", 78, 1152, 1152 / 44100 * 1000],
  ["g711-alaw.flv", 1, 256, 32],
  ["g711-mulaw.flv", 1, 256, 32]
] as const) {
  it(`keeps decoded sample counts separate from the FLV clock in ${file}`, () => {
    const bytes = new Uint8Array(readFileSync(new URL(`./fixtures/${file}`, import.meta.url)));
    const options = { decodeAudio: false, limits: {
      maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
    } };
    const track = parseFlv(bytes, options).tracks.find(track => track.type === "audio")!;
    assert.equal(track.timescale, 1000);
    assert.equal(track.samples.length, count);
    assert.ok(track.samples.every(sample => sample.duration === duration));
    const result = probeFlv(bytes, { ...options, showFrames: true, showPackets: true });
    const frames = result.frames!.filter(frame => frame.media_type === "audio");
    assert.equal(frames.length, count);
    for (const frame of frames) assert.equal(frame.nb_samples, samples);
    assert.equal(result.streams.find(stream => stream.codec_type === "audio")!.time_base, "1/1000");
    assert.deepEqual(frames.map(frame => [frame.pts, frame.pkt_dts, frame.pkt_duration]),
      track.samples.map(sample => [sample.pts, sample.dts, duration]));
    assert.deepEqual(result.packets!.filter(packet => packet.codec_type === "audio")
      .map(packet => [packet.pts, packet.dts, packet.duration]),
    track.samples.map(sample => [sample.pts, sample.dts, duration]));
  });
}
