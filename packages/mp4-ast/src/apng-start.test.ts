import assert from "node:assert/strict";
import { it } from "node:test";
import { apngAst } from "./containers/apng.js";
import fixtures from "./fixtures/apng-frame-count.json" with { type: "json" };

// Recorded FFprobe 7.0.2 leaves both APNG summary starts unknown.
for (const { frames, inputHex } of fixtures) {
  it(`omits APNG summary starts while retaining ${frames} packet timestamps`, () => {
    const result = apngAst().probe(Buffer.from(inputHex, "hex"), { showPackets: true });
    assert.equal(result.streams[0]!.start_pts, undefined);
    assert.equal(result.streams[0]!.start_time, undefined);
    assert.equal(result.format.start_time, undefined);
    assert.equal(result.packets!.length, frames);
    for (const [index, packet] of result.packets!.entries()) {
      assert.equal(packet.pts, index * 40000);
      assert.equal(packet.pts_time, (index / 25).toFixed(6));
    }
  });
}
