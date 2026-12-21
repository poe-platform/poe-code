import assert from "node:assert/strict";
import { it } from "node:test";
import { apngAst } from "./containers/apng.js";
import fixtures from "./fixtures/apng-frame-count.json" with { type: "json" };

// Recorded FFprobe 7.0.2 omits stream/format durations for these 25 fps APNGs.
for (const { frames, inputHex, stream } of fixtures) {
  it(`omits inferred APNG summary durations while retaining ${frames} packet durations`, () => {
    const result = apngAst().probe(Buffer.from(inputHex, "hex"), { showPackets: true });
    assert.equal(result.streams[0]!.duration_ts, undefined);
    assert.equal(result.streams[0]!.duration, undefined);
    assert.equal(result.format.duration, undefined);
    assert.equal(result.streams[0]!.nb_read_packets, stream.nb_read_packets);
    assert.equal(result.packets!.length, frames);
    for (const [index, packet] of result.packets!.entries()) {
      assert.equal(packet.pts_time, (index / 25).toFixed(6));
      assert.equal(packet.duration_time, "0.040000");
    }
  });
}
