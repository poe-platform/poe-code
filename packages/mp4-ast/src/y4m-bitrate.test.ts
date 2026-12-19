import assert from "node:assert/strict";
import { it } from "node:test";
import { y4mAst } from "./containers/adapters.js";
import { concatBytes, encodeUtf8 } from "./binary.js";

// ffprobe omits stream.bit_rate: Y4M does not declare a codec bitrate.
for (const seekable of [true, false]) {
  it(`omits the inferred Y4M stream bitrate (seekable=${seekable})`, () => {
    const input = concatBytes([
      encodeUtf8("YUV4MPEG2 W4 H2 F25:1 Ip A1:1 C420jpeg\n"),
      ...[0, 1, 2, 3].flatMap(frame => [encodeUtf8("FRAME\n"),
        Uint8Array.from({ length: 12 }, (_, pixel) => frame + pixel)])
    ]);
    const probe = y4mAst().probe(input, { seekable });
    assert.equal(probe.streams[0]!.bit_rate, undefined);
    if (seekable) {
      assert.equal(probe.format.bit_rate, "5550");
      assert.equal(probe.format.duration, "0.160000");
    }
  });
}
