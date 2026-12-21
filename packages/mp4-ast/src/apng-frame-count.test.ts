import assert from "node:assert/strict";
import { it } from "node:test";
import { apngAst } from "./containers/apng.js";
import fixtures from "./fixtures/apng-frame-count.json" with { type: "json" };

// Recorded FFprobe 7.0.2 results: acTL does not expose stream nb_frames.
for (const { frames, inputHex, stream } of fixtures) {
  it(`omits APNG nb_frames while retaining ${frames} counted packets`, () => {
    const result = apngAst().probe(Buffer.from(inputHex, "hex"));
    assert.equal(result.streams[0]!.nb_frames, undefined);
    assert.equal(result.streams[0]!.nb_read_packets, stream.nb_read_packets);
  });
}
