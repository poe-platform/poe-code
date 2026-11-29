import assert from "node:assert/strict";
import { test } from "node:test";
import { encodePopplerChunks } from "./output-encoding.js";

for (const [text, expected] of [
  ["Hello\n\n\f", [0, 72, 0, 101, 0, 108, 0, 108, 0, 111, 0, 10, 0, 10, 0, 12]],
  ["é😀", [0, 0xe9, 0xd8, 0x3d, 0xde, 0]],
  ["", []]
] as const) {
  test(`UTF-16 emits BOM-free big-endian bytes for ${JSON.stringify(text)}`, async () => {
    async function* input() {
      // Split every UTF-8 sequence to exercise streaming decoder boundaries.
      for (const byte of new TextEncoder().encode(text)) yield new Uint8Array([byte]);
    }
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodePopplerChunks(input(), "UTF-16", "unix")) chunks.push(chunk);
    assert.deepEqual([...Buffer.concat(chunks)], expected);
  });
}
