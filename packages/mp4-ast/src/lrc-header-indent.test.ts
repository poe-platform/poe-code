import assert from "node:assert/strict";
import { it } from "node:test";
import { lrcAst } from "./containers/lrc.js";

// Recorded FFprobe WASM 5.1.4 format tags for LF and CRLF inputs.
for (const newline of ["\n", "\r\n"]) {
  for (const [header, tags] of [
    [" [ti:Song]", { artist: "Kay", "[ti": "Song" }],
    ["\t[ti:Song]", { artist: "Kay", "[ti": "Song" }],
    ["[ti:Song]", { artist: "Kay", title: "Song" }]
  ] as const) {
    it(`preserves LRC metadata for ${JSON.stringify(header)} with newline=${JSON.stringify(newline)}`, () => {
      const bytes = new TextEncoder().encode([
        "[ar:Kay]", header, "[00:01.00]Hello", "[00:03.00]World", ""
      ].join(newline));
      assert.deepEqual(lrcAst().probe!(bytes, {}).format.tags, tags);
      assert.deepEqual(lrcAst().parse(bytes).tracks[0]!.samples.map(sample => [
        sample.pts, sample.duration, new TextDecoder().decode(sample.data)
      ]), [[1000, 2000, "Hello"], [3000, 0xffffffff, "World"]]);
    });
  }
}
