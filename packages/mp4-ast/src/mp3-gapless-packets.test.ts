import assert from "node:assert/strict";
import { it } from "node:test";
import { mp3Ast } from "./index.js";

// FFmpeg n7.0.2: encoder delay 576 + decoder delay 529; padding 727 - 529.
// MPEG-2/2.5 frames contain only 576 samples, but the first packet keeps the full skip.
for (const [rate, header, size, count, xing] of [
  [44100, [255, 251, 144, 0], 417, 2, 36],
  [22050, [255, 243, 128, 192], 208, 4, 13],
  [8000, [255, 227, 136, 192], 576, 4, 13]
] as const) for (const gapless of [true, false]) {
  it(`preserves MP3 packet trimming at ${rate} Hz, gapless=${gapless}`, async () => {
    const bytes = new Uint8Array(size * (count + (gapless ? 1 : 0)));
    for (let offset = 0; offset < bytes.length; offset += size) bytes.set(header, offset);
    if (gapless) {
      bytes.set(new TextEncoder().encode("Xing"), xing);
      const view = new DataView(bytes.buffer);
      view.setUint32(xing + 4, 1);
      view.setUint32(xing + 8, count);
      bytes.set(new TextEncoder().encode("Lavc"), xing + 12);
      bytes.set([36, 2, 215], xing + 12 + 21);
    }
    const plugin = mp3Ast(), options = { showPackets: true, showFrames: true };
    for (const result of [
      plugin.probe(bytes, options),
      await plugin.probeMetadata!({ size: bytes.length, async read(offset, length) {
        return bytes.subarray(offset, offset + Math.min(length, 17));
      } }, options),
      await plugin.probeMetadataStream!({ async *[Symbol.asyncIterator]() {
        for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
      } }, options)
    ]) {
      const packets = Array.from(result.packets!);
      assert.equal(packets.length, count);
      assert.deepEqual(packets.map(packet => packet.side_data_list), gapless ? [
        [{ side_data_type: "Skip Samples", skip_samples: 1105, discard_padding: 0, skip_reason: 0, discard_reason: 0 }],
        ...Array.from({ length: count - 2 }, () => undefined),
        [{ side_data_type: "Skip Samples", skip_samples: 0, discard_padding: 198, skip_reason: 0, discard_reason: 0 }]
      ] : Array.from({ length: count }, () => undefined));
      const samples = rate === 44100 ? 1152 : 576;
      assert.deepEqual(packets.map(packet => [packet.pts, packet.duration, packet.size]),
        Array.from({ length: count }, (_, index) => [index * samples * 14112000 / rate, samples * 14112000 / rate, String(size)]));
      assert.deepEqual(Array.from(result.frames!, frame => frame.nb_samples), gapless
        ? rate === 44100 ? [47, 954] : [47, 576, 378]
        : Array.from({ length: count }, () => samples));
    }
  });
}
