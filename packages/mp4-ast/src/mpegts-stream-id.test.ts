import assert from "node:assert/strict";
import { it } from "node:test";
import { createSyntheticMp4, parseMp4, probeMpegTs, serializeMpegTs } from "./index.js";

// Recorded with upstream FFprobe 8.0.1 WASM: the parser emits a buffered
// H.264 frame with the next PES packet's properties; EOF has no properties.
for (const frameCount of [1, 2, 3]) for (const changingId of [false, true]) {
  it(`retains MPEG-TS stream IDs for ${frameCount} H.264 packets (changing=${changingId})`, () => {
    const bytes = serializeMpegTs(parseMp4(createSyntheticMp4({
      width: 16, height: 16, fps: 10, frameCount, includeAudio: false
    })));
    let pesIndex = 0;
    for (let offset = 0; offset < bytes.length; offset += 188) {
      if (!(bytes[offset + 1]! & 0x40)) continue;
      const start = offset + 4 + (bytes[offset + 3]! & 0x20 ? bytes[offset + 4]! + 1 : 0);
      if (bytes[start] !== 0 || bytes[start + 1] !== 0 || bytes[start + 2] !== 1) continue;
      bytes[start + 3] = 224 + (changingId ? pesIndex : 0);
      pesIndex++;
    }
    assert.equal(pesIndex, frameCount);
    const packets = probeMpegTs(bytes, { showPackets: true }).packets!;
    assert.deepEqual(packets.map(({ pts, side_data_list }) => ({ pts, side_data_list })),
      Array.from({ length: frameCount }, (_, index) => ({
        pts: 126000 + index * 9000,
        side_data_list: index === frameCount - 1 ? undefined
          : [{ side_data_type: "MPEGTS Stream ID", id: 224 + (changingId ? index + 1 : 0) }]
      })));
    assert.ok(!Object.hasOwn(packets.at(-1)!, "side_data_list"));
  });
}
