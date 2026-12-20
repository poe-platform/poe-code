import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { probeWavSource, probeWavStream, wavAst } from "./index.js";

// Recorded FFprobe WASM 5.1.4: absent, NUL-only, and CRLF-terminated history.
const cases: { name: string; inputHex: string; expected: { format: { tags: Record<string, string> } } }[] = JSON.parse(
  readFileSync(new URL("./fixtures/wav-coding-history.json", import.meta.url), "utf8")
);
for (const { name, inputHex, expected } of cases) {
  for (const trailing of [false, true]) {
    it(`preserves Broadcast WAV coding history: ${name}, trailing=${trailing}`, async () => {
      const recorded = Buffer.from(inputHex, "hex");
      const dataOffset = recorded.length - 208;
      const bytes = trailing
        ? Buffer.concat([recorded.subarray(0, 36), recorded.subarray(dataOffset), recorded.subarray(36, dataOffset)])
        : recorded;
      assert.deepEqual(wavAst().probe(bytes).format.tags, expected.format.tags);
      const source = await probeWavSource({ size: bytes.length, async read(offset, length) {
        assert.ok(length <= 16384);
        const samplesStart = trailing ? 44 : dataOffset + 8;
        assert.ok(offset + length <= samplesStart || offset >= samplesStart + 200, "must not read PCM samples");
        return bytes.subarray(offset, offset + Math.min(length, 7));
      } });
      assert.deepEqual(source.format.tags, expected.format.tags);
      const streamed = await probeWavStream((async function* () {
        for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
      })());
      assert.deepEqual(streamed.format.tags, trailing ? {} : expected.format.tags);
    });
  }
}
