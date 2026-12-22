import assert from "node:assert/strict";
import { it } from "node:test";
import { parseMp4Boxes, serializeMp4 } from "./mp4.js";
import { parseRawAudio } from "./containers/raw-audio.js";

for (const channels of [1, 2]) {
  it(`encodes ${channels}-channel PCM16 as float32 MOV with matching packet sizes`, () => {
    const frames = channels === 1 ? 64 : 1031;
    const input = Buffer.alloc(frames * channels * 2);
    const expected = Buffer.alloc(frames * channels * 4);
    for (let i = 0; i < frames * channels; i++) {
      const value = (i % 17 - 8) * 3072;
      input.writeInt16LE(value, i * 2);
      expected.writeFloatLE(value / 32768, i * 4);
    }
    const doc = parseRawAudio(input, "s16le", { sampleRate: 8000, channels });
    const bytes = serializeMp4(doc, { format: "mov", audioCodec: "pcm_f32le" });
    const boxes = parseMp4Boxes(bytes);
    let children: readonly (typeof boxes)[number][] = boxes;
    for (const type of ["moov", "trak", "mdia", "minf", "stbl"]) {
      children = children.find(box => box.type === type)!.children!;
    }
    const entry = Buffer.from(children.find(box => box.type === "stsd")!.payload).subarray(8);
    assert.equal(entry.toString("ascii", 4, 8), "fl32");
    // FFmpeg 7.0.2's QuickTime v1 description: 32-bit packets, 16-bit legacy field.
    assert.equal(entry.readUInt16BE(16), 1);
    assert.equal(entry.readUInt16BE(24), channels);
    assert.equal(entry.readUInt32BE(32), 8000 * 65536);
    assert.equal(entry.readUInt32BE(36), 1);
    assert.equal(entry.readUInt32BE(40), 4);
    assert.equal(entry.readUInt32BE(44), channels * 4);
    const wave = parseMp4Boxes(entry.subarray(52)).find(box => box.type === "wave")!;
    assert.deepEqual(Buffer.from(parseMp4Boxes(wave.payload).find(box => box.type === "enda")!.payload), Buffer.from([0, 1]));
    assert.deepEqual(Buffer.from(boxes.find(box => box.type === "mdat")!.payload), expected);
    const stsz = Buffer.from(children.find(box => box.type === "stsz")!.payload);
    const packetCount = stsz.readUInt32BE(8);
    let size = 0;
    for (let i = 0; i < packetCount; i++) size += stsz.readUInt32BE(4) || stsz.readUInt32BE(12 + i * 4);
    assert.equal(size, expected.length);
    assert.deepEqual(Buffer.concat(doc.tracks[0]!.samples.map(sample => sample.data)), input);
    for (const limits of [{ maxOutputBytes: expected.length - 1 }, { maxMemoryBytes: expected.length - 1 }, { maxCpuMs: -1 }]) {
      assert.throws(() => serializeMp4(doc, { format: "mov", audioCodec: "pcm_f32le", limits }), /max/);
    }
  });
}
