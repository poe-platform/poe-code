import assert from "node:assert/strict";
import { it } from "node:test";
import { realtextAst } from "./containers/realtext.js";

for (const [window, duration] of [["", 6000], [' duration="3"', 300], [' duration="0:01.25"', 125]] as const) {
  for (const end of ["", ' end="1"', ' end="0"', ' end="2"']) {
    it(`uses window ${window || "default"} duration unless end ${end || "missing"} is later`, () => {
      const doc = realtextAst().parse(new TextEncoder().encode(
        `<window${window}><time begin="1"${end}><clear/>Alpha</window>`
      ));
      const expectedDuration = end === ' end="2"' ? 100 : duration;
      assert.deepEqual(doc.tracks[0]!.samples.map(sample => ({
        pts: sample.pts, duration: sample.duration, text: new TextDecoder().decode(sample.data)
      })), [{ pts: 100, duration: expectedDuration, text: "Alpha" }]);
      assert.equal(doc.duration, 100 + expectedDuration);
      assert.equal(doc.tracks[0]!.duration, doc.duration);
      assert.equal(doc.durationSeconds, 1 + expectedDuration / 100);
    });
  }
}
