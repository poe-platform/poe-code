import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts } from "./containers/adapters.js";
import { probeMp4, serializeMp4 } from "./mp4.js";

// Demuxer names from FFmpeg n7.0.2 libavformat/pcmdec.c.
const names = {
  s8: "PCM signed 8-bit",
  u8: "PCM unsigned 8-bit",
  s16le: "PCM signed 16-bit little-endian",
  s16be: "PCM signed 16-bit big-endian",
  s24le: "PCM signed 24-bit little-endian",
  s24be: "PCM signed 24-bit big-endian",
  s32le: "PCM signed 32-bit little-endian",
  s32be: "PCM signed 32-bit big-endian",
  u16le: "PCM unsigned 16-bit little-endian",
  u16be: "PCM unsigned 16-bit big-endian",
  u24le: "PCM unsigned 24-bit little-endian",
  u24be: "PCM unsigned 24-bit big-endian",
  u32le: "PCM unsigned 32-bit little-endian",
  u32be: "PCM unsigned 32-bit big-endian",
  f32le: "PCM 32-bit floating-point little-endian",
  f32be: "PCM 32-bit floating-point big-endian",
  f64le: "PCM 64-bit floating-point little-endian",
  f64be: "PCM 64-bit floating-point big-endian",
  alaw: "PCM A-law",
  mulaw: "PCM mu-law",
  vidc: "PCM Archimedes VIDC"
};
const plugins = allMediaAsts();

for (const [format, longName] of Object.entries(names)) {
  it(`reports the ${format} demuxer name without decoding audio`, () => {
    const plugin = plugins.find(plugin => plugin.id === format)!;
    const probe = plugin.probe(new Uint8Array(8226), {
      decodeAudio: false, limits: { maxMemoryBytes: 0 }
    });
    assert.equal(probe.format.format_name, format);
    assert.equal(probe.format.format_long_name, longName);
    assert.equal(plugin.formatLongName, longName);
  });
}

it("preserves 4113 mono PCM samples and actual MOV metadata", () => {
  const plugin = plugins.find(plugin => plugin.id === "s16le")!;
  const bytes = new Uint8Array(8226);
  const options = { decodeAudio: false, showPackets: true, showFrames: true };
  const probe = plugin.probe(bytes, options);
  assert.deepEqual(probe.packets?.map(packet => [packet.pts, packet.size]), [[0, "8192"], [4096, "34"]]);
  const mov = serializeMp4(plugin.parse(bytes, options), { format: "mov" });
  assert.equal(probeMp4(mov, options).format.format_long_name, "QuickTime / MOV");
});
