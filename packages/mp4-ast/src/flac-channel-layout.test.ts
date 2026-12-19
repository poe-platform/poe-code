import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { flacAst } from "./containers/adapters.js";

// Retained verbatim FLAC: one 37-sample frame at 8000 Hz, independent channels.
// Default layouts: FFmpeg n7.0.2 libavcodec/flac.c and libavutil/channel_layout.c.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/flac-channel-layouts.json", import.meta.url), "utf8")) as
  { channels: number; bits: number; hex: string }[];
const layouts = ["mono", "stereo", "3.0", "quad", "5.0(side)", "5.1(side)", "6.1", "7.1"];

for (const { channels, bits, hex } of fixtures) {
  it(`reports the default layout for ${channels}-channel ${bits}-bit FLAC across record readers`, async () => {
    const bytes = Buffer.from(hex, "hex");
    const plugin = flacAst();
    const options = { showFrames: true, showPackets: true };
    const results = [plugin.probe(bytes, options),
      await plugin.probeMetadata!({ size: bytes.length, async read(offset, size) {
        assert.ok(size <= 16384);
        return bytes.subarray(offset, offset + Math.min(size, 7));
      } }, { ...options, filename: "/in.flac" }),
      await plugin.probeMetadataStream!({ async *[Symbol.asyncIterator]() {
        const borrowed = new Uint8Array(3);
        for (let offset = 0; offset < bytes.length; offset += borrowed.length) {
          const part = bytes.subarray(offset, offset + borrowed.length);
          borrowed.set(part);
          yield borrowed.subarray(0, part.length);
        }
        borrowed.fill(0);
      } }, { ...options, filename: "pipe:0" })];
    for (const result of results) {
      const stream = result.streams[0]!;
      assert.equal(stream.channels, channels);
      assert.equal(stream.channel_layout, layouts[channels - 1]);
      assert.equal(stream.duration_ts, 37);
      assert.equal(stream.nb_read_frames, "1");
      assert.equal(stream.nb_read_packets, "1");
      assert.equal(stream.nb_frames, undefined);
      assert.deepEqual(Array.from(result.frames!, frame => frame.nb_samples), [37]);
      assert.deepEqual(Array.from(result.packets!, packet => packet.duration), [37]);
    }
  });
}
