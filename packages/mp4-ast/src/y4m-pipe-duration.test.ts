import assert from "node:assert/strict";
import { it } from "node:test";
import { y4mAst } from "./containers/adapters.js";
import { concatBytes, encodeUtf8 } from "./binary.js";

// FFmpeg n7.0.2 Linux: avio_size(pipe) returns -ENOSYS (-38).
// yuv4mpegdec divides (size - header bytes) by the nominal frame size,
// truncating toward zero, independently of the number of packets read.
for (const [width, ticks] of [[4, -4], [16, -1], [40, 0]] as const) {
  for (const [rate, pipeDuration, fileDuration] of [
    ["25:1", width === 4 ? "-0.160000" : width === 16 ? "-0.040000" : "0.000000", "0.160000"],
    ["30000:1001", width === 4 ? "-0.133467" : width === 16 ? "-0.033367" : "0.000000", "0.133467"]
  ] as const) {
    for (const tagged of [false, true]) {
      it(`reports Linux Y4M pipe duration for W${width} F${rate}, tags=${tagged}`, () => {
        const bytes = concatBytes([
          encodeUtf8(`YUV4MPEG2 W${width} H2 F${rate} Ip A1:1 C420jpeg\n`),
          ...[0, 1, 2, 3].flatMap(frame => [
            encodeUtf8(tagged ? "FRAME Xabc=123\n" : "FRAME\n"),
            new Uint8Array(width * 3).fill(frame)
          ])
        ]);
        const pipe = y4mAst().probe(bytes, { seekable: false, showPackets: true });
        assert.equal(pipe.streams[0]!.duration_ts, ticks);
        assert.equal(pipe.streams[0]!.duration, pipeDuration);
        assert.equal(pipe.streams[0]!.nb_read_packets, "4");
        assert.equal(pipe.packets!.length, 4);
        assert.equal(pipe.format.duration, undefined);
        const file = y4mAst().probe(bytes, { seekable: true });
        assert.equal(file.streams[0]!.duration_ts, tagged && width === 4 ? 6 : 4);
        assert.equal(file.streams[0]!.duration, tagged && width === 4
          ? rate === "25:1" ? "0.240000" : "0.200200" : fileDuration);
        assert.equal(file.streams[0]!.nb_read_packets, "4");
      });
    }
  }
}
