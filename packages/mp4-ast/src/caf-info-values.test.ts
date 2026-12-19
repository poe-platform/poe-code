import assert from "node:assert/strict";
import { it } from "node:test";
import { cafAst } from "./containers/caf.js";

// Recorded FFprobe WASM 5.1.4 results: 100 mono PCM16 samples at 8000 Hz.
// FFmpeg 7.0.2 cafdec.c uses a 1024-byte buffer including the terminator.
const description = Buffer.from("636166660001000064657363000000000000002040bf4000000000006c70636d0000000200000002000000010000000100000010", "hex");
const data = Buffer.concat([Buffer.from("6461746100000000000000cc00000000", "hex"), Buffer.alloc(200)]);
const cases = [
  { name: "short UTF-8", key: "title", input: "Mélodie", expected: "Mélodie" },
  { name: "1023 ASCII bytes", key: "artist", input: "A".repeat(1023), expected: "A".repeat(1023) },
  { name: "1024 ASCII bytes", key: "artist", input: "A".repeat(1024), expected: "A".repeat(1023) },
  { name: "1024 UTF-8 bytes", key: "title", input: "é".repeat(511) + "AB", expected: "é".repeat(511) + "A" },
  { name: "custom value", key: "session", input: "A".repeat(1024), expected: "A".repeat(1023) }
];

for (const { name, key, input, expected } of cases) {
  for (const afterData of [false, true]) {
    it(`bounds CAF ${name} before decoding, with info ${afterData ? "after" : "before"} data`, () => {
      const entries = Buffer.from(`${key}\0${input}\0album\0Disc\0`);
      const header = Buffer.alloc(16);
      header.write("info");
      header.writeBigInt64BE(BigInt(entries.length + 4), 4);
      header.writeUInt32BE(2, 12);
      const info = Buffer.concat([header, entries]);
      const bytes = Buffer.concat([description, ...(afterData ? [data, info] : [info, data])]);
      const original = Buffer.from(bytes);
      const ast = cafAst();
      assert.deepEqual(ast.probe(bytes).format.tags, { [key]: expected, album: "Disc" });
      assert.deepEqual(ast.parse(bytes, { decodeAudio: false }).metadata,
        key === "session" ? { custom: { session: expected }, album: "Disc" } : { [key]: expected, album: "Disc" });
      assert.deepEqual(bytes, original);
    });
  }
}
