import assert from "node:assert/strict";
import { it } from "node:test";
import { lrcAst } from "./containers/lrc.js";

// Recorded FFprobe WASM 5.1.4 tags: av_dict_set replaces case-insensitive keys.
for (const newline of ["\n", "\r\n"]) {
  it(`keeps the last freeform LRC tag spelling and value with newline=${JSON.stringify(newline)}`, () => {
    const bytes = new TextEncoder().encode([
      "[ar:Kay]", "[group:One]", "[gROUP:Two]",
      "[00:01.00]Hello", "[00:03.00]World", ""
    ].join(newline));
    assert.deepEqual(lrcAst().probe!(bytes, {}).format.tags, { artist: "Kay", gROUP: "Two" });
    const doc = lrcAst().parse(bytes);
    assert.deepEqual(doc.tracks[0]!.samples.map(sample => [
      sample.pts, sample.duration, new TextDecoder().decode(sample.data)
    ]), [[1000, 2000, "Hello"], [3000, 0xffffffff, "World"]]);
    assert.equal(doc.byteLength, bytes.length);
  });
}

it("replaces repeated freeform LRC keys across interleaved headers", () => {
  const bytes = new TextEncoder().encode(
    "[group:One]\n[mood:Calm]\n[gROUP:Two]\n[group:Three]\n[mOOD:]\n[00:01.00]Hello\n");
  assert.deepEqual(lrcAst().probe!(bytes, {}).format.tags, { group: "Three", mOOD: "" });
});
