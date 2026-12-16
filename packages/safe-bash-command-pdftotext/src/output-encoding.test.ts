import assert from "node:assert/strict";
import { test } from "node:test";
import { encodePopplerChunks, encodeHtmlOutput } from "./output-encoding.js";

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
    assert.deepEqual([...encodeHtmlOutput(text, "UTF-16")], expected);
  });
}

// Poppler UnicodeMapTables.h: unmapped text is omitted, including controls.
for (const [encoding, text, expected] of [
  ["Symbol", "α✁", [0x61]],
  ["ZapfDingbats", "α✁", [0x21]],
  ["Symbol", "A αβµμ∆ΔΩΩ∞→\uf8fe\n😀", [0x20, 0x61, 0x62, 0x6d, 0x44, 0x57, 0xa5, 0xae, 0xfe]],
  ["ZapfDingbats", "A ✁✂➾→①\n😀", [0x20, 0x21, 0x22, 0xfe, 0xd5, 0xac]],
  ["Latin1", "café", [0x63, 0x61, 0x66, 0xe9]],
  ["UTF-8", "α✁", [0xce, 0xb1, 0xe2, 0x9c, 0x81]]
] as const) {
  test(`${encoding} emits its mapped bytes for ${JSON.stringify(text)}`, async () => {
    async function* input() {
      for (const byte of new TextEncoder().encode(text)) yield Uint8Array.of(byte);
    }
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodePopplerChunks(input(), encoding, "dos")) chunks.push(chunk);
    assert.deepEqual([...Buffer.concat(chunks)], expected);
  });
}

for (const [encoding, mapped] of [["Symbol", [0x61, 0xa5]], ["ZapfDingbats", [0x21, 0xfe]]] as const) {
  test(`HTML keeps markup and emits single-byte ${encoding} symbols`, () => {
    assert.deepEqual([...encodeHtmlOutput("<p>α∞✁➾</p>\n", encoding)], [
      ...new TextEncoder().encode("<p>"), ...mapped, ...new TextEncoder().encode("</p>\n")
    ]);
  });
}
