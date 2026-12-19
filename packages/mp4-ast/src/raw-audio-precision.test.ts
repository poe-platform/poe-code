import assert from "node:assert/strict";
import { it } from "node:test";
import { rawAudioAsts } from "./containers/raw-audio.js";

// FFmpeg n7.0.2 libavcodec/pcm.c sets raw precision for AV_SAMPLE_FMT_S32.
for (const [format, bits, sampleFormat, rawBits] of [
  ["s24le", 24, "s32", "24"], ["s24be", 24, "s32", "24"],
  ["u24le", 24, "s32", "24"], ["u24be", 24, "s32", "24"],
  ["s32le", 32, "s32", "32"], ["s32be", 32, "s32", "32"],
  ["u32le", 32, "s32", "32"], ["u32be", 32, "s32", "32"],
  ["s16le", 16, "s16", undefined], ["s16be", 16, "s16", undefined],
  ["u16le", 16, "s16", undefined], ["u16be", 16, "s16", undefined],
  ["f32le", 32, "flt", undefined], ["f32be", 32, "flt", undefined]
] as const) {
  it(`reports ${format} raw precision without decoding samples`, () => {
    const width = bits / 8;
    const probe = rawAudioAsts().find(plugin => plugin.id === format)!.probe(new Uint8Array(4113 * width), {
      decodeAudio: false, showPackets: true, showFrames: true, limits: { maxMemoryBytes: 0 }
    });
    const stream = probe.streams[0]!;
    assert.equal(stream.sample_fmt, sampleFormat);
    assert.equal(stream.bits_per_sample, bits);
    assert.equal(stream.bits_per_raw_sample, rawBits);
    assert.equal(stream.nb_read_packets, "2");
    assert.equal(stream.nb_read_frames, "2");
    assert.deepEqual(probe.packets?.map(packet => [packet.pts, packet.size]),
      [[0, String(4096 * width)], [4096, String(17 * width)]]);
  });
}
