import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { probeWavSource, probeWavStream, wavAst } from "./index.js";

// Recorded FFprobe WASM 5.1.4 tags for mono 8 kHz PCM WAV files.
const cases: { name: string; inputHex: string; tags: Record<string, string> }[] = JSON.parse(
  readFileSync(new URL("../../../tests/fixtures/media/wav-custom-info.json", import.meta.url), "utf8")
);
for (const { name, inputHex, tags } of cases) {
  it(`keeps the final custom WAV INFO spelling: ${name}`, async () => {
    const bytes = Buffer.from(inputHex, "hex");
    assert.deepEqual(wavAst().probe(bytes).format.tags, tags);
    const source = await probeWavSource({ size: bytes.length, async read(offset, length) {
      assert.ok(length <= 16384);
      assert.ok(offset + length <= bytes.length - 200, "must not read PCM samples");
      return bytes.subarray(offset, offset + Math.min(length, 3));
    } });
    assert.deepEqual(source.format.tags, tags);
    const streamed = await probeWavStream((async function* () {
      for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.subarray(offset, offset + 3);
    })());
    assert.deepEqual(streamed.format.tags, tags);
  });
}
