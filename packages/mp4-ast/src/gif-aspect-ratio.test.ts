import assert from "node:assert/strict";
import { it } from "node:test";
import { gifAst } from "./containers/adapters.js";

// Recorded FFprobe results for a three-frame 4x4 GIF with byte 12 varied.
for (const [aspect, ratio] of [[0, undefined], [17, "1:2"], [49, "1:1"], [113, "2:1"]] as const) {
  it(`preserves GIF pixel aspect byte ${aspect} in stream and frame reports`, () => {
    const bytes = Buffer.from("R0lGODlhBAAEAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAABAAEAAACBISPCQUAIfkEAFoAAAAsAAAAAAQABACAAIAAAAAAAgSEjwkFACH5BAAKAAAALAAAAAAEAAQAgAAA/wAAAAIEhI8JBQA7", "base64");
    bytes[12] = aspect;
    const ast = gifAst();
    const probe = ast.probe(bytes, { showFrames: true });
    assert.equal(probe.streams[0]!.sample_aspect_ratio, ratio);
    assert.equal(probe.streams[0]!.display_aspect_ratio, ratio);
    assert.deepEqual(probe.frames!.map(frame => frame.sample_aspect_ratio), [ratio, ratio, ratio]);
    assert.equal(ast.serialize(ast.parse(bytes), { videoCodec: "copy" })[12], aspect);
  });
}
