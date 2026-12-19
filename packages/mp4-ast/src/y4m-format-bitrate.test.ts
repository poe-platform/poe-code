import assert from "node:assert/strict";
import { it } from "node:test";
import { y4mAst } from "./containers/adapters.js";
import { concatBytes, encodeUtf8 } from "./binary.js";

// Recorded @ffmpeg/core 0.12.10 results: format bitrate uses the duration
// rounded to microseconds, then truncates the quotient (libavformat/demux.c).
for (const [rate, header, size, duration, bitrate] of [
  ["30000:1001", "FRAME\n", 117, "0.133467", "7012"],
  ["30000:1001", "FRAME Xabc=123\n", 153, "0.200200", "6113"],
  ["60000:1001", "FRAME\n", 117, "0.066733", "14026"],
  ["25:1", "FRAME\n", 111, "0.160000", "5550"],
  ["25:1", "FRAME Xabc=123\n", 147, "0.240000", "4900"]
] as const) {
  it(`reports the truncated Y4M format bitrate at ${rate} with ${size} bytes`, () => {
    const input = concatBytes([
      encodeUtf8(`YUV4MPEG2 W4 H2 F${rate} Ip A1:1 C420jpeg\n`),
      ...[0, 1, 2, 3].flatMap(frame => [encodeUtf8(header),
        Uint8Array.from({ length: 12 }, (_, pixel) => frame + pixel)])
    ]);
    const { format } = y4mAst().probe(input, { seekable: true });
    assert.equal(format.size, String(size));
    assert.equal(format.duration, duration);
    assert.equal(format.bit_rate, bitrate);
  });
}
