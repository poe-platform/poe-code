import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";

// Recorded FFprobe WASM 5.1.4 results for independently encoded 4x2 QOI images.
for (const [pixFmt, hex] of [
  ["rgb24", "716f696600000004000000020300fe003758fe0a3758fe143758fe1e3758fe283758fe323758fe3c3758fe4637580000000000000001"],
  ["rgba", "716f696600000004000000020400ff00375800ff0a37581eff1437583cff1e37585aff28375878ff32375896ff3c3758b4ff463758d20000000000000001"]
] as const) {
  for (const colorspace of [0, 1]) {
    it(`reports QOI ${pixFmt} stream and frame transfer for colorspace ${colorspace}`, () => {
      const bytes = Buffer.from(hex, "hex");
      bytes[13] = colorspace;
      const result = image2Ast().probe(bytes, { showFrames: true });
      assert.equal(result.streams.length, 1);
      assert.equal(result.frames!.length, 1);
      for (const row of [result.streams[0]!, result.frames![0]!]) {
        assert.equal(row.pix_fmt, pixFmt);
        const color = Object.fromEntries(Object.entries(row).filter(([key, value]) =>
          ["color_transfer", "color_space", "color_primaries"].includes(key) && value !== undefined));
        assert.deepEqual(color, colorspace === 1 ? { color_transfer: "linear" } : {});
      }
    });
  }
}
