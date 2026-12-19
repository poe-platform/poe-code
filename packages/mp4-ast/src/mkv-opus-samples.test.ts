import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, probeMkv, serializeMkv } from "./containers/mkv.js";

// Recorded FFprobe 5.1.4 (@ffmpeg/core 0.12.10) decoded sample counts.
for (const [file, middle, last, total] of [
  ["opus-delay.webm", 49, 312, 48000],
  ["opus-padding-mono.webm", 49, 312, 48000],
  ["opus-padding-surround.webm", 49, 312, 48000],
  ["opus-remux.mkv", 36, 792, 36000]
] as const) {
  it(`counts decoded Opus samples and preserves packet timestamps for ${file}`, () => {
    const bytes = readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
    const doc = parseMkv(bytes, { decodeAudio: false });
    const track = doc.tracks.find(track => track.type === "audio")!;
    const probe = probeMkv(bytes, { showFrames: true, showPackets: true, limits: {
      maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
    } });
    const counts = probe.frames!.filter(frame => frame.media_type === "audio").map(frame => frame.nb_samples);
    assert.deepEqual(counts, [648, ...Array<number>(middle).fill(960), last]);
    assert.equal(counts.reduce<number>((sum, count) => sum + count!, 0), total);
    assert.deepEqual(probe.packets!.filter(packet => packet.codec_type === "audio").map(packet =>
      [packet.pts, packet.dts, packet.duration]), track.samples.map(sample => [sample.pts, sample.dts, sample.duration]));
  });
}

it("carries Opus pre-skip across short packets and applies final padding once", () => {
  const bytes = readFileSync(new URL("./fixtures/opus-padding-mono.webm", import.meta.url));
  const doc = parseMkv(bytes, { decodeAudio: false });
  const track = doc.tracks.find(track => track.type === "audio")!;
  const samples = Array.from({ length: 4 }, (_, index) => ({
    ...track.samples[0]!, data: new Uint8Array([0x80]), size: 1,
    pts: index * 3, dts: index * 3, duration: 3,
    ...(index === 3 ? { discardPaddingNs: 500000 } : {})
  }));
  const input = serializeMkv({ ...doc, tracks: [{ ...track, samples }] });
  const probe = probeMkv(input, { showFrames: true, showPackets: true });
  assert.deepEqual(probe.frames!.map(frame => frame.nb_samples), [48, 96]);
  assert.equal(probe.packets!.length, 4);
  assert.equal(probe.streams[0]!.nb_read_frames, "2");
});
