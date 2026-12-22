import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeWav, mpegFrame } from "@poe-code/audio-ast";
import { mp3Ast, parseWav } from "./containers/adapters.js";
import { readMp3Frames, writeMp3Frames } from "./containers/mp3-frames.js";
import { MediaBudgetTracker } from "./types.js";

// Recorded FFmpeg n7.0.2 libmp3lame -q:a 2.5 Xing header expectations.
for (const [sampleRate, channels, expectedIndex] of [
  [44100, 1, 4], [44100, 2, 5], [48000, 1, 5], [32000, 2, 3], [22050, 1, 7]
] as const) {
  it(`selects the Xing bitrate at ${sampleRate} Hz with ${channels} channels`, () => {
    const count = 2048;
    const doc = parseWav(encodeWav({ sampleRate, channels: Array.from({ length: channels }, (_, channel) =>
      Float64Array.from({ length: count }, (_, i) => 0.3 * Math.sin(i * (0.1 + channel * 0.03)))) }));
    const plugin = mp3Ast();
    const outputs = [undefined, 128000].map(audioBitrate => plugin.serialize(doc, { audioQuality: 2.5, audioBitrate }));
    for (const [index, bytes] of outputs.entries()) {
      const offset = 10 + bytes[6]! * 2097152 + bytes[7]! * 16384 + bytes[8]! * 128 + bytes[9]!;
      const header = new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0);
      assert.equal((header >>> 12) & 15, index === 0 ? expectedIndex : sampleRate === 22050 ? 12 : 9);
      const frame = mpegFrame(header, offset, bytes.length);
      assert.equal(frame.rate, sampleRate);
      assert.equal(frame.channels, channels);
      assert.equal(header & 0x10200, 0x10000); // No CRC or padding.
      const packets = readMp3Frames(bytes);
      assert.equal(packets.reduce((sum, packet) => sum + packet.samples - packet.skipSamples - packet.discardPadding, 0), count);
      const copied = plugin.serialize(plugin.parse(bytes), { audioCodec: "copy" });
      assert.deepEqual(readMp3Frames(copied).map(packet => copied.subarray(packet.offset, packet.offset + packet.size)),
        packets.map(packet => bytes.subarray(packet.offset, packet.offset + packet.size)));
    }
    const packetBytes = outputs.map(bytes => readMp3Frames(bytes).map(packet =>
      bytes.subarray(packet.offset, packet.offset + packet.size)));
    assert.deepEqual(packetBytes[0], packetBytes[1]);
  });
}

it("charges the selected Xing frame and output to MP3 serialization limits", () => {
  const data = new Uint8Array(182);
  data.set([255, 251, 64, 192]);
  const plugin = mp3Ast(), doc = plugin.parse(data);
  // A 44.1 kHz mono Xing frame needs 182 bytes at index 4; the empty ID3 tag is 10 bytes.
  const size = 10 + 182 + data.length;
  const budget = new MediaBudgetTracker({ maxOutputBytes: size, maxMemoryBytes: 4096 });
  assert.equal(plugin.serialize(doc, { audioCodec: "copy", budget }).length, size);
  assert.equal(budget.getStats().currentMemoryBytes, size);
  assert.ok(budget.getStats().peakMemoryBytes >= size + 182);
  assert.throws(() => plugin.serialize(doc, { audioCodec: "copy", limits: { maxOutputBytes: size - 1 } }), /maxOutputBytes/);
  assert.throws(() => plugin.serialize(doc, { audioCodec: "copy", limits: { maxMemoryBytes: size - 1 } }), /maxMemoryBytes/);
  assert.throws(() => plugin.serialize(doc, { audioCodec: "copy", audioBitrate: 128000,
    limits: { maxOutputBytes: size } }), /maxOutputBytes/);
  assert.deepEqual(writeMp3Frames([{ data }], false), data);
});

for (const [bitrate, index] of [[70000, 5], [72000, 5], [73000, 6], [320000, 14]] as const) {
  it(`selects the nearest supported Xing bitrate to ${bitrate}`, () => {
    const data = new Uint8Array(418);
    data.set([255, 250, 146, 192]); // Protected and padded source packet.
    const bytes = writeMp3Frames([{ data }], true, bitrate);
    assert.equal(bytes[2]! >>> 4, index);
    assert.equal(bytes[1]! & 1, 1);
    assert.equal(bytes[2]! & 2, 0);
    assert.deepEqual(bytes.subarray(bytes.length - data.length), data);
  });
}

it("retains only the output allocation and unwinds failed Xing allocations", () => {
  const data = new Uint8Array(417);
  data.set([255, 251, 144, 192]);
  for (const writeXing of [false, true]) {
    const size = data.length + (writeXing ? 182 : 0);
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 23 + size + (writeXing ? 182 : 0) });
    budget.allocateMemory(23);
    assert.equal(writeMp3Frames([{ data }], writeXing, 0, budget).length, size);
    assert.equal(budget.getStats().currentMemoryBytes, 23 + size);
    const limited = new MediaBudgetTracker({ maxMemoryBytes: 23 + size - 1 });
    limited.allocateMemory(23);
    assert.throws(() => writeMp3Frames([{ data }], writeXing, 0, limited), /maxMemoryBytes/);
    assert.equal(limited.getStats().currentMemoryBytes, 23);
  }
});
