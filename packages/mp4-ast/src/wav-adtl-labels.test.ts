import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { probeWavSource, probeWavStream, wavAst } from "./index.js";
import type { MediaProbeResult } from "./types.js";

// Recorded FFmpeg n7.0.2 results, also checked with FFprobe WASM 5.1.4.
const cases: { name: string; inputBase64: string; chapters: MediaProbeResult["chapters"] }[] = JSON.parse(
  readFileSync(new URL("./fixtures/wav-adtl-labels.json", import.meta.url), "utf8")
);

for (const { name, inputBase64, chapters } of cases) {
  it(`stops WAV labels at a non-labl entry within each adtl LIST: ${name}`, async () => {
    const bytes = Buffer.from(inputBase64, "base64");
    const expected = chapters.map(chapter => ({ ...chapter, tags: chapter.tags ?? {} }));
    assert.deepEqual(wavAst().probe(bytes).chapters, expected);
    const ranged = await probeWavSource({ size: bytes.length, async read(offset, length) {
      assert.ok(length <= 16384);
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
