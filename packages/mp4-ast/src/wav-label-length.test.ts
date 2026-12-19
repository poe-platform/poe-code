import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { probeWavSource, probeWavStream, wavAst } from "./index.js";
import type { MediaProbeResult } from "./types.js";

// Recorded FFmpeg n7.0.2 results, also checked with FFprobe WASM 5.1.4.
const cases: { name: string; inputBase64: string; chapters: MediaProbeResult["chapters"] }[] = JSON.parse(
  readFileSync(new URL("./fixtures/wav-label-length.json", import.meta.url), "utf8")
);

for (const { name, inputBase64, chapters } of cases) {
  it(`bounds WAV label text to 511 bytes: ${name}`, async () => {
    const bytes = Buffer.from(inputBase64, "base64");
    const expected = chapters.map(chapter => ({ ...chapter, tags: chapter.tags ?? {} }));
    assert.deepEqual(wavAst().probe(bytes).chapters, expected);
    const ranged = await probeWavSource({ size: bytes.length, async read(offset, length) {
      assert.ok(length <= 511, "must bound reads before decoding label text");
      assert.ok(offset + length <= bytes.length - 200, "must not read PCM samples");
      return bytes.subarray(offset, offset + Math.min(length, 3));
    } });
    assert.deepEqual(ranged.chapters, expected);
    const streamed = await probeWavStream((async function* () {
      for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.subarray(offset, offset + 3);
    })(), { seekable: true });
    assert.deepEqual(streamed.chapters, expected);
  });
}

for (const length of [65536, 65537]) {
  it(`skips the complete ${length}-byte label and padding before the next label`, async () => {
    const original = Buffer.from(cases[0]!.inputBase64, "base64");
    const label = original.indexOf("labl"), list = original.indexOf("LIST");
    const oldLength = original.readUInt32LE(label + 4);
    const payload = Buffer.alloc(length, 0x78);
    // 511 UTF-8 bytes, followed by text that must never be read or decoded.
    const title = "é".repeat(255) + "x";
    payload.write(title);
    const bytes = Buffer.concat([
      original.subarray(0, label + 12), payload,
      Buffer.alloc(length & 1), original.subarray(label + 8 + oldLength + (oldLength & 1))
    ]);
    bytes.writeUInt32LE(length + 4, label + 4);
    bytes.writeUInt32LE(original.readUInt32LE(list + 4) + bytes.length - original.length, list + 4);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    const expected = cases[0]!.chapters.map((chapter, index) => ({
      ...chapter, tags: index === 0 ? { title } : chapter.tags
    }));
    assert.deepEqual(wavAst().probe(bytes).chapters, expected);
    let labelBytesRead = 0;
    const ranged = await probeWavSource({ size: bytes.length, async read(offset, size) {
      if (offset >= label + 12 && offset < label + 12 + length) {
        labelBytesRead += size;
        assert.ok(offset + size <= label + 12 + 511, "must skip the discarded label suffix");
      }
      return bytes.subarray(offset, offset + size);
    } });
    assert.equal(labelBytesRead, 511);
    assert.deepEqual(ranged.chapters, expected);
    const streamed = await probeWavStream((async function* () {
      for (let offset = 0; offset < bytes.length; offset += 257) yield bytes.subarray(offset, offset + 257);
    })(), { seekable: true });
    assert.deepEqual(streamed.chapters, expected);
  });
}
