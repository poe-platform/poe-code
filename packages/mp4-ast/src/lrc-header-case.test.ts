import assert from "node:assert/strict";
import { it } from "node:test";
import { lrcAst } from "./containers/lrc.js";

// Recorded FFprobe WASM 5.1.4 format tags; only the first key character must be lowercase.
for (const newline of ["\n", "\r\n"]) {
  for (const [header, tags] of [
    ["[TI:Song]", { artist: "Kay" }],
    ["[tI:Song]", { artist: "Kay", title: "Song" }],
    ["[ti:Song]", { artist: "Kay", title: "Song" }]
  ] as const) {
    it(`reads LRC header ${header} with newline=${JSON.stringify(newline)}`, () => {
      const bytes = new TextEncoder().encode([
        "[ar:Kay]", header, "[00:01.00]Hello", "[00:03.00]World", ""
      ].join(newline));
      assert.deepEqual(lrcAst().probe!(bytes, {}).format.tags, tags);
      const doc = lrcAst().parse(bytes);
      assert.deepEqual(doc.tracks[0]!.samples.map(sample => [
        sample.pts, sample.duration, new TextDecoder().decode(sample.data)
      ]), [[1000, 2000, "Hello"], [3000, 0xffffffff, "World"]]);
    });
  }
}
