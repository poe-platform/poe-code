import assert from "node:assert/strict";
import { it } from "node:test";
import { apngAst } from "./containers/apng.js";
import fixtures from "./fixtures/apng-frame-count.json" with { type: "json" };

// Recorded FFprobe 7.0.2: full-canvas SOURCE frames are intra pictures.
for (const { frames, inputHex } of fixtures) {
  it(`reports APNG intra picture types for ${frames} frames and preserves key flags`, () => {
    const result = apngAst().probe(Buffer.from(inputHex, "hex"), { showFrames: true, showPackets: true });
    assert.deepEqual(result.frames!.map(({ pict_type, key_frame }) => ({ pict_type, key_frame })),
      Array.from({ length: frames }, () => ({ pict_type: "I", key_frame: 1 })));
    assert.deepEqual(result.packets!.map(({ flags }) => flags), Array(frames).fill("K__"));
  });
}
