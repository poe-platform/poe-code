import assert from "node:assert/strict";
import { it } from "node:test";
import { probeMp4, probeMp4Source } from "./index.js";
import fixtures from "./fixtures/h264-full-range.json" with { type: "json" };

// Recorded 4x2 lossless H.264 4:4:4 samples. Both SPS records declare full
// range; only the write_colr control also declares it in an MP4 nclx box.
for (const reader of ["resident", "source"]) {
  for (const color of ["spsOnly", "nclx", "nclxLimited"] as const) {
    it(`probes H.264 ${color} pixel format through the ${reader} reader`, async () => {
      const bytes = Buffer.from(fixtures[color === "spsOnly" ? "spsOnly" : "nclx"], "hex");
      if (color === "nclxLimited") {
        const offset = bytes.indexOf("nclx");
        assert.ok(offset >= 0);
        bytes[offset + 10] = 0;
      }
      const probe = reader === "resident" ? probeMp4(bytes) : await probeMp4Source({
        size: bytes.length,
        async read(offset, length) { return bytes.subarray(offset, offset + length); }
      });
      const streams = [];
      for await (const stream of probe.streams) streams.push(stream);
      assert.equal(streams.length, 1);
      for (const stream of streams) {
        assert.equal(stream.codec_name, "h264");
        assert.equal(stream.width, 4);
        assert.equal(stream.height, 2);
        assert.equal(stream.color_range, color === "nclxLimited" ? "tv" : "pc");
        assert.equal(stream.pix_fmt, color === "nclxLimited" ? "yuv444p" : "yuvj444p");
      }
    });
  }
}
