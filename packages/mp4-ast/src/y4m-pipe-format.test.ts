import assert from "node:assert/strict";
import { it } from "node:test";
import { y4mAst } from "./containers/adapters.js";
import { concatBytes, encodeUtf8 } from "./binary.js";

// Recorded @ffmpeg/core 0.12.10 results: pipe format metadata contains
// start_time, but no size, duration or bit_rate, even after counting packets.
for (const rate of ["25:1", "30000:1001"]) {
  for (const tagged of [false, true]) {
    const input = concatBytes([
      encodeUtf8(`YUV4MPEG2 W4 H2 F${rate} Ip A1:1 C420jpeg\n`),
      ...[0, 1, 2, 3].flatMap(frame => [
        encodeUtf8(tagged ? "FRAME Xabc=123\n" : "FRAME\n"),
        Uint8Array.from({ length: 12 }, (_, pixel) => frame + pixel)
      ])
    ]);
    for (const seekable of [undefined, true, false]) {
      it(`reports Y4M format fields for ${rate}, tags=${tagged}, seekable=${seekable}`, () => {
        const probe = y4mAst().probe(input, { seekable, showPackets: true });
        assert.equal(probe.format.start_time, "0.000000");
        if (seekable === false) {
          assert.equal(probe.format.size, undefined);
          assert.equal(probe.format.duration, undefined);
          assert.equal(probe.format.bit_rate, undefined);
        } else {
          const duration = rate === "25:1"
            ? (tagged ? "0.240000" : "0.160000")
            : (tagged ? "0.200200" : "0.133467");
          const bitRate = rate === "25:1" ? (tagged ? "4900" : "5550") : (tagged ? "6114" : "7013");
          assert.equal(probe.format.size, String(input.length));
          assert.equal(probe.format.duration, duration);
          assert.equal(probe.format.bit_rate, bitRate);
        }
        assert.equal(probe.streams[0]!.nb_read_packets, "4");
        assert.equal(probe.streams[0]!.nb_read_frames, "4");
        assert.deepEqual(probe.packets!.map(packet => packet.pts), tagged ? [0, 1, 3, 4] : [0, 1, 2, 3]);
      });
    }
  }
}
