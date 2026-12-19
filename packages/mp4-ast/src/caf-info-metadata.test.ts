import assert from "node:assert/strict";
import { it } from "node:test";
import { cafAst } from "./containers/caf.js";

// Recorded FFprobe 5.1.4 results: 100 mono PCM samples at 8000 Hz.
const header = Buffer.from("636166660001000064657363000000000000002040bf4000000000006c70636d0000000200000002000000010000000100000010", "hex");
const data = Buffer.concat([Buffer.from("6461746100000000000000cc00000000", "hex"), Buffer.alloc(200)]);
const cases = [
  { name: "empty key", info: "696e666f00000000000000170000000200556e7573656400616c62756d004469736300", tags: { album: "Disc" } },
  { name: "standard keys", info: "696e666f000000000000001a000000027469746c6500536f6e6700616c62756d004469736300", tags: { title: "Song", album: "Disc" } },
  { name: "custom keys", info: "696e666f000000000000002500000003617274697374004a6f686e0079656172003230323600616c62756d004469736300", tags: { artist: "John", year: "2026", album: "Disc" } }
];

for (const { name, info, tags } of cases) {
  for (const trailing of [false, true]) {
    it(`reports CAF tags with ${name} ${trailing ? "after" : "before"} data`, () => {
      const chunk = Buffer.from(info, "hex");
      const bytes = Buffer.concat([header, ...(trailing ? [data, chunk] : [chunk, data])]);
      assert.deepEqual(cafAst().probe(bytes).format.tags, tags);
    });
  }
}
