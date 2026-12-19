import assert from "node:assert/strict";
import { it } from "node:test";
import { parseY4m, y4mAst } from "./containers/adapters.js";
import { concatBytes, encodeUtf8 } from "./binary.js";

// Recorded @ffmpeg/core 0.12.10 timestamps use the physical FRAME header
// offset divided by the nominal payload + 6-byte header record size.
for (const [rate, numerator, denominator] of [["25:1", 25, 1], ["30000:1001", 30000, 1001]] as const) {
  for (const { name, headers, ticks, positions } of [
    { name: "plain", headers: Array<string>(4).fill("FRAME\n"), ticks: [0, 1, 2, 3], positions: [45, 63, 81, 99] },
    { name: "tagged", headers: Array<string>(4).fill("FRAME Xabc=123\n"), ticks: [0, 1, 3, 4], positions: [54, 81, 108, 135] },
    { name: "mixed", headers: ["FRAME Xabc=123\n", "FRAME\n", "FRAME Xabc=123\n", "FRAME\n"],
      ticks: [0, 1, 2, 4], positions: [54, 72, 99, 117] }
  ]) {
    it(`uses physical ${name} Y4M header offsets for ${rate} timestamps`, () => {
      const input = concatBytes([
        encodeUtf8(`YUV4MPEG2 W4 H2 F${rate} Ip A1:1 C420jpeg\n`),
        ...headers.flatMap((header, frame) => [encodeUtf8(header), Uint8Array.from({ length: 12 }, (_, pixel) => frame + pixel)])
      ]);
      const doc = parseY4m(input);
      assert.deepEqual(doc.tracks[0]!.samples.map(({ pts, dts, duration }) => ({ pts, dts, duration })),
        ticks.map(tick => ({ pts: tick * denominator, dts: tick * denominator, duration: denominator })));
      assert.deepEqual(doc.tracks[0]!.decodedVideoFrames!.map(frame => frame.ptsSeconds),
        ticks.map(tick => tick / (numerator / denominator)));
      const probe = y4mAst().probe(input, { showPackets: true, showFrames: true });
      assert.deepEqual(probe.packets!.map(({ pts, dts, pos, size, duration }) => ({ pts, dts, pos, size, duration })),
        ticks.map((tick, index) => ({ pts: tick, dts: tick, pos: String(positions[index]! + (rate === "25:1" ? 0 : 6)), size: "12", duration: 1 })));
      assert.deepEqual(probe.frames!.map(frame => frame.pts), ticks);
      assert.equal(probe.streams[0]!.nb_read_packets, "4");
      assert.equal(probe.streams[0]!.nb_read_frames, "4");
    });
  }
}
