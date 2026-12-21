import assert from "node:assert/strict";
import { it } from "node:test";
import { parseWav, serializeWav } from "./index.js";

for (const frames of [65, 256, 257, 513]) {
  for (const bitexact of [false, true]) {
    it(`writes ${frames} stereo WAV peak frames with bitexact=${bitexact}`, t => {
      t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 0, 2, 3, 4, 5, 6) });
      const input = Buffer.alloc(44 + frames * 4);
      input.write("RIFF"); input.writeUInt32LE(input.length - 8, 4); input.write("WAVEfmt ", 8);
      input.writeUInt32LE(16, 16); input.writeUInt16LE(1, 20); input.writeUInt16LE(2, 22);
      input.writeUInt32LE(8000, 24); input.writeUInt32LE(32000, 28);
      input.writeUInt16LE(4, 32); input.writeUInt16LE(16, 34);
      input.write("data", 36); input.writeUInt32LE(frames * 4, 40);
      for (let i = 0; i < frames; i++) {
        input.writeInt16LE((i % 17 - 8) * 1028, 44 + i * 4);
        input.writeInt16LE((i % 13 - 6) * 516, 46 + i * 4);
      }
      const doc = parseWav(input);
      const options = { writePeak: "on" as const, bitexact, audioCodec: "pcm_s16le" };
      const output = Buffer.from(serializeWav(doc, options));
      assert.equal(output.readUInt32LE(4), output.length - 8);
      const chunks = new Map<string, Buffer>();
      for (let offset = 12; offset < output.length;) {
        const size = output.readUInt32LE(offset + 4);
        chunks.set(output.toString("ascii", offset, offset + 4), output.subarray(offset + 8, offset + 8 + size));
        offset += 8 + size + size % 2;
      }
      assert.deepEqual(chunks.get("data"), input.subarray(44));
      if (frames < 256) {
        assert.equal(chunks.has("levl"), false);
        return;
      }
      const peak = chunks.get("levl")!;
      const blocks = Math.ceil(frames / 256);
      assert.equal(peak.length, 120 + blocks * 8);
      assert.deepEqual(Array.from({ length: 8 }, (_, i) => peak.readUInt32LE(i * 4)),
        [1, 2, 2, 256, 2, blocks, 0xffffffff, 128]);
      const timestamp = Buffer.alloc(28);
      if (!bitexact) timestamp.write("2026:01:02:03:04:05:006");
      assert.deepEqual(peak.subarray(32, 60), timestamp);
      assert.deepEqual(peak.subarray(60, 120), Buffer.alloc(60));
      // Full blocks contain both extrema; the final partial block has one frame.
      const extrema = Array.from({ length: Math.floor(frames / 256) }, () => [8224, 8224, 3096, 3096]).flat();
      if (frames === 257) extrema.push(0, 7196, 1548, 0);
      if (frames === 513) extrema.push(0, 6168, 0, 516);
      assert.deepEqual(Array.from({ length: extrema.length }, (_, i) => peak.readUInt16LE(120 + i * 2)), extrema);
      t.mock.timers.tick(1000);
      const later = Buffer.from(serializeWav(doc, options));
      if (bitexact) assert.deepEqual(later, output);
      else assert.notDeepEqual(later, output);
    });
  }
}
