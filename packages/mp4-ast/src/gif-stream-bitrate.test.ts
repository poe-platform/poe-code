import assert from "node:assert/strict";
import { it } from "node:test";
import { gifAst } from "./containers/adapters.js";
import { buildProbeResultFromDoc } from "./mp4.js";
import fixtures from "./fixtures/gif-frame-positions.json" with { type: "json" };

// FFprobe 7.0.2 omits stream bitrate for both recordings, even with known duration.
for (const [index, { name, hex }] of fixtures.entries()) {
  it(`keeps GIF bitrate at format level for ${name}`, () => {
    const bytes = Buffer.from(hex, "hex");
    const ast = gifAst();
    for (const result of [ast.probe(bytes),
      buildProbeResultFromDoc(ast.parse(bytes, { decodeFrames: false }), bytes.length, "clip.gif")]) {
      const stream = result.streams[0]!;
      assert.equal(stream.bit_rate, undefined);
      assert.equal(stream.nb_frames, index === 0 ? "4" : "12");
      assert.equal(stream.duration_ts, index === 0 ? 8 : 132);
      assert.equal(stream.duration, index === 0 ? "0.080000" : "1.320000");
      assert.equal(result.format.bit_rate, index === 0 ? "130600" : "132521");
      assert.equal(result.format.duration, stream.duration);
    }
  });
}
