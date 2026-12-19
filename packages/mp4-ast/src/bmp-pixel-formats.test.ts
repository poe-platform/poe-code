import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import cases from "./bmp-pixel-formats.json" with { type: "json" };

// Recorded FFmpeg 5.1.4 showinfo formats for these uncompressed BMPs.
for (const { w, h, bpp, fmt, fixture } of cases) {
  for (const topDown of [false, true]) {
    for (const offset of [0, 7]) {
      it(`preserves ${bpp}-bit BMP stream/frame format, top-down=${topDown}, offset=${offset}`, () => {
        const input = Buffer.from(fixture, "base64");
        const bytes = Buffer.alloc(offset + input.length).subarray(offset);
        bytes.set(input);
        if (topDown) bytes.writeInt32LE(-h, 22);
        const ast = image2Ast();
        assert.equal(ast.detect(bytes, "a.bmp"), true);
        const result = ast.probe(bytes, { filename: "a.bmp", showFrames: true });
        assert.equal(result.streams.length, 1);
        assert.equal(result.frames!.length, 1);
        for (const row of [result.streams[0]!, result.frames![0]!]) {
          assert.equal(row.pix_fmt, fmt);
          assert.equal(row.width, w);
          assert.equal(row.height, h);
        }
      });
    }
  }
}
