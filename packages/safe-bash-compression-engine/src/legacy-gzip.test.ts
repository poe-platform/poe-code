import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipMembers } from "./gunzip.js";

// Recorded with GNU gzip 1.14 -dc: exit 0, empty stderr, and the bytes below.
// pack: A=1, B=00, EOF=01. LZH cases exercise constant and canonical tables,
// then overlapping 256-byte matches across the 8192-byte dictionary boundary.
const cases = [
  ["pack", "1f1e00000004020100414285", "ABBA"],
  ["pack mixed lengths", "1f1e0000000603010100414243a282", "ABCABC"],
  ["LZH", "1fa0000400000410000000", "AAAA"],
  ["LZH implicit end", "1fa0000400000410", "AAAA"],
  ["LZH empty", "1fa0", ""],
  ["LZH Huffman", "1fa0000420042430b700600000", "ABBA"],
  ["LZH matches", "1fa00001000004100002800001fd000000", "A".repeat(10241)],
  ["LZH distance", "1fa000010000041000001000004200000100001000100000", "ABABA"],
] as const;

async function decode(hex: string, force = false, stride = 1): Promise<Buffer> {
  const input = Buffer.from(hex, "hex");
  const source = (async function* () {
    for (let offset = 0; offset < input.length; offset += stride) yield input.subarray(offset, offset + stride);
  })();
  const output: Uint8Array[] = [];
  for await (const bytes of gunzipMembers(source, new AbortController().signal, force, () => assert.fail("unexpected warning"))) output.push(bytes);
  return Buffer.concat(output);
}

test("recognized legacy inputs reject truncation and invalid tables even when forced", async () => {
  for (const hex of [
    "1f1e", "1f1e0000000400", "1f1e000000040201004142",
    "1f1e00000005020100414285", "1f1e0000000402020041424385",
    "1fa00001f8", "1fa0000100001ff0000000",
  ]) await assert.rejects(decode(hex, true), /unexpected end|invalid (pack|LZH)/u, hex);
});

test("legacy decompression yields to cancellation and closes its input", async () => {
  // A constant LZH block needs no compressed bits per literal.
  const bytes = Buffer.from("1fa0ffff00000410000000", "hex");
  const controller = new AbortController(), reason = { stop: "legacy decode" };
  let closed = false, size = 0;
  const source = (async function* () { try { yield bytes; } finally { closed = true; } })();
  const timer = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(async () => {
      for await (const chunk of gunzipMembers(source, controller.signal, false, () => {})) size += chunk.length;
    }, error => error === reason);
    assert.ok(size <= 8192);
    assert.equal(closed, true);
  } finally { clearImmediate(timer); }
});

for (const [format, hex, expected] of cases) {
  test(`gunzip decodes ${format} across input boundaries, including forced mode`, async () => {
    for (const force of [false, true]) for (const stride of [1, 4096]) {
      assert.equal((await decode(hex, force, stride)).toString(), expected);
    }
  });
}
