import assert from "node:assert/strict";
import test from "node:test";
import { decode, encode } from "./codec.js";
import { encoding } from "./options.js";

test("character consumers share iconv's legacy byte mappings and invalid-unit boundaries", () => {
  for (const [name, bytes, point] of [
    ["ISO-8859-1", [0xe9], 0xe9],
    ["ISO-8859-15", [0xa4], 0x20ac],
    ["EUC-JP", [0xa4, 0xa2], 0x3042],
    ["SHIFT_JIS", [0x82, 0xa0], 0x3042],
  ] as const) {
    const codec = encoding(name);
    assert.deepEqual(decode(Uint8Array.from(bytes), 0, codec, false), { count: bytes.length, value: point });
    assert.deepEqual(encode(point, codec), bytes);
  }
  assert.deepEqual(decode(Uint8Array.of(0xa4), 0, "eucjp", false), { count: 0, error: "incomplete" });
  assert.equal(encode(0x3042, "latin1"), undefined);
});
