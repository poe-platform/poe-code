import assert from "node:assert/strict";
import { it } from "node:test";
import { probeWavSource, probeWavStream, wavAst } from "./index.js";

// FFprobe WASM 5.1.4 recordings: 100 mono PCM samples at 8 kHz.
const cases = [
  { name: "NUL-only title", header: "524946460201000057415645666d74201000000001000100401f0000803e0000020010004c4953540e000000494e464f494e414d01000000000064617461c8000000", tags: { title: "" } },
  { name: "empty title replaces Hello", header: "524946461001000057415645666d74201000000001000100401f0000803e0000020010004c4953541c000000494e464f494e414d0600000048656c6c6f00494e414d01000000000064617461c8000000", tags: { title: "" } },
  { name: "absent INFO", header: "52494646ec00000057415645666d74201000000001000100401f0000803e00000200100064617461c8000000", tags: {} }
];

for (const { name, header, tags } of cases) {
  it(`preserves WAV metadata presence: ${name}`, async () => {
    const bytes = Buffer.from(header + "00".repeat(200), "hex");
    assert.deepEqual(wavAst().probe(bytes).format.tags ?? {}, tags);
    const source = await probeWavSource({ size: bytes.length, async read(offset, length) {
      assert.ok(length <= 16384);
      assert.ok(offset + length <= header.length / 2, "must not read PCM samples");
      return bytes.subarray(offset, offset + Math.min(length, 3));
    } });
    assert.deepEqual(source.format.tags ?? {}, tags);
    const streamed = await probeWavStream((async function* () {
      for (let offset = 0; offset < bytes.length; offset += 3) yield bytes.subarray(offset, offset + 3);
    })());
    assert.deepEqual(streamed.format.tags ?? {}, tags);
  });
}
