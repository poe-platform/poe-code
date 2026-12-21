import assert from "node:assert/strict";
import { it } from "node:test";
import { gifAst } from "./containers/adapters.js";
import { buildProbeResultFromDoc } from "./mp4.js";
import fixtures from "./fixtures/gif-format-bitrate.json" with { type: "json" };

// Recorded FFprobe 7.0.2: truncate fractional bits per second for GIF containers.
for (const fixture of fixtures) {
  it(`truncates GIF container bitrate for ${fixture.name}`, () => {
    const bytes = Buffer.from(fixture.hex, "hex");
    const ast = gifAst();
    for (const result of [ast.probe(bytes),
      buildProbeResultFromDoc(ast.parse(bytes, { decodeFrames: false }), bytes.length, "clip.gif")]) {
      assert.equal(result.format.bit_rate, fixture.format.bit_rate);
      assert.equal(result.format.duration, fixture.format.duration);
      assert.equal(result.format.size, fixture.format.size);
    }
  });
}
