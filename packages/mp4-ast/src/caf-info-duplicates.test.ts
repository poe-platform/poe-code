import assert from "node:assert/strict";
import { it } from "node:test";
import { cafAst } from "./containers/caf.js";

// FFprobe WASM 5.1.4 recordings: 100 mono PCM16 samples at 8 kHz.
// FFmpeg n7.0.2 cafdec.c uses av_dict_set(..., 0): last spelling and value win.
const header = Buffer.from("636166660001000064657363000000000000002040bf4000000000006c70636d0000000200000002000000010000000100000010", "hex");
const data = Buffer.concat([Buffer.from("6461746100000000000000cc00000000", "hex"), Buffer.alloc(200)]);
const cases = [
  { name: "distinct keys", info: "000000027469746c6500536f6e6700616c62756d004469736300", tags: { title: "Song", album: "Disc" } },
  { name: "same spelling", info: "000000037469746c65004f6e65007469746c650054776f00616c62756d004469736300", tags: { title: "Two", album: "Disc" } },
  { name: "standard to custom spelling", info: "000000037469746c65004f6e65005449544c450054776f00616c62756d004469736300", tags: { TITLE: "Two", album: "Disc" } },
  { name: "custom spelling", info: "00000003547261636b004f6e6500747261636b0054776f00616c62756d004469736300", tags: { track: "Two", album: "Disc" } }
];

function infoChunk(payload: Uint8Array): Buffer {
  const chunk = Buffer.alloc(12);
  chunk.write("info");
  chunk.writeBigInt64BE(BigInt(payload.length), 4);
  return Buffer.concat([chunk, payload]);
}

for (const { name, info, tags } of cases) {
  for (const afterData of [false, true]) {
    it(`keeps the last CAF info entry for ${name}, after data: ${afterData}`, () => {
      const chunk = infoChunk(Buffer.from(info, "hex"));
      const bytes = Buffer.concat([header, ...(afterData ? [data, chunk] : [chunk, data])]);
      assert.deepEqual(cafAst().probe(bytes).format.tags, tags);
    });
  }
}

it("replaces custom and standard spellings across separate CAF info chunks", () => {
  const first = infoChunk(Buffer.from("\0\0\0\x02TITLE\0One\0Track\0One\0"));
  const last = infoChunk(Buffer.from("\0\0\0\x02title\0Two\0track\0Two\0"));
  assert.deepEqual(cafAst().probe(Buffer.concat([header, first, data, last])).format.tags,
    { title: "Two", track: "Two" });
});

it("folds only ASCII letters and safely replaces prototype-named CAF tags", () => {
  const info = infoChunk(Buffer.from("\0\0\0\x06Ä\0One\0ä\0Two\0__PROTO__\0old\0__proto__\0new\0Constructor\0old\0constructor\0new\0"));
  assert.deepEqual(cafAst().probe(Buffer.concat([header, info, data])).format.tags,
    { Ä: "One", ä: "Two", ["__proto__"]: "new", constructor: "new" });
});
