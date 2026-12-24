import assert from "node:assert/strict";
import { it } from "node:test";
import { apngAst } from "./containers/apng.js";
import fixtures from "./fixtures/apng-average-rate.json" with { type: "json" };

// Recorded FFprobe 7.0.2, including fractional and zero-numerator delays.
for (const { name, inputHex, stream } of fixtures) {
  it(`estimates APNG average frame rate for ${name}`, () => {
    const result = apngAst().probe(Buffer.from(inputHex, "hex"));
    assert.equal(result.streams[0]!.time_base, stream.time_base);
    assert.equal(result.streams[0]!.avg_frame_rate, stream.avg_frame_rate);
    assert.equal(result.streams[0]!.nb_read_packets, stream.nb_read_packets);
  });
}
