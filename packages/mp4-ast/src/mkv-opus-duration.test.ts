import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMkv, probeMkv } from "./containers/mkv.js";
import { opusPacketDuration } from "./opus.js";

// Recorded FFprobe 5.1.4 packet rows: timestamps retain millisecond rounding,
// while every encoded packet contains 960 samples, including the padded tail.
for (const [file, count, padding] of [
  ["opus-delay.webm", 51, 648],
  ["opus-padding-mono.webm", 51, 648],
  ["opus-padding-surround.webm", 51, 648],
  ["opus-remux.mkv", 38, 168]
] as const) {
  it(`uses encoded Opus packet durations for ${file}`, () => {
    const bytes = readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
    const limits = { maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000 };
    const doc = parseMkv(bytes, { decodeAudio: false, limits });
    const track = doc.tracks.find(track => track.type === "audio")!;
    const expected = Array.from({ length: count }, (_, index) => [index === 0 ? -7 : index * 20 - 6, 20]);
    assert.deepEqual(track.samples.map(sample => [sample.pts, sample.duration]), expected);
    assert.equal(track.samples.at(-1)!.discardPaddingNs, padding * 1e9 / 48000);
    const packets = probeMkv(bytes, { showPackets: true, limits }).packets!.filter(packet => packet.codec_type === "audio");
    assert.deepEqual(packets.map(packet => [packet.pts, packet.duration]), expected);
    assert.deepEqual(packets.map(packet => packet.dts), expected.map(row => row[0]));
  });
}

it("reads Opus duration across SILK, hybrid, CELT, and packet frame counts", () => {
  for (const [packet, samples] of [
    [[0x00], 480], [[0x08], 960], [[0x10], 1920], [[0x18], 2880],
    [[0x60], 480], [[0x68], 960],
    [[0x80], 120], [[0x88], 240], [[0x90], 480], [[0x98], 960],
    [[0xf8], 960], [[0xfc], 960], [[0xf9], 1920], [[0xfa], 1920],
    [[0xfb, 3], 2880], [[0xfb, 6], 5760]
  ] as const) assert.equal(opusPacketDuration(Uint8Array.from(packet)), samples);
  for (const packet of [[], [0xfb], [0xfb, 0], [0xfb, 7]]) {
    assert.throws(() => opusPacketDuration(Uint8Array.from(packet)), /Opus packet/);
  }
});
