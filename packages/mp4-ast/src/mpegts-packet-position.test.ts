import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { hlsAst, parseMpegTs, probeMpegTs } from "./index.js";

// FFmpeg 6.1.1: testsrc2=size=32x32:rate=10:duration=0.6, libx264,
// -g 2 -keyint_min 2 -sc_threshold 0 -f hls -hls_time 0.2 -hls_list_size 0.
// Native FFprobe 6.1.1 and FFmpeg 8.0.1 WASM report 564 and 1880 for segment 0.
const segments = [0, 1].map(index => new Uint8Array(readFileSync(
  new URL(`./fixtures/h264-position-${index}.ts.bin`, import.meta.url))));
const positions = [[564, 1880], [564, 1128]];

for (const stride of [188, 192]) {
  for (const padded of [false, true]) {
    it(`retains H.264 PES positions with ${stride}-byte framing and padding=${padded}`, () => {
      const source = segments[0]!;
      const packets: Uint8Array[] = [];
      for (let offset = 0; offset < source.length; offset += 188) {
        // Different padding before each PES prevents a constant-offset workaround.
        if (padded && positions[0]!.includes(offset)) {
          for (let i = 0; i < (offset === 564 ? 1 : 2); i++) {
            const packet = new Uint8Array(188).fill(0xff);
            packet.set([0x47, 0x1f, 0xff, 0x10]);
            packets.push(packet);
          }
        }
        packets.push(source.subarray(offset, offset + 188));
      }
      const bytes = new Uint8Array(packets.length * stride);
      packets.forEach((packet, index) => bytes.set(packet, index * stride + stride - 188));
      const expected = positions[0]!.map((offset, index) =>
        (offset / 188 + (padded ? index === 0 ? 1 : 3 : 0)) * stride);
      const samples = parseMpegTs(bytes).tracks[0]!.samples;
      const baseline = parseMpegTs(source).tracks[0]!.samples;
      assert.deepEqual(samples.map(sample => sample.offset), expected);
      assert.deepEqual(probeMpegTs(bytes, { showPackets: true }).packets?.map(packet => packet.pos), expected.map(String));
      assert.deepEqual(samples.map(({ offset: _offset, ...sample }) => sample),
        baseline.map(({ offset: _offset, ...sample }) => sample));
      assert.deepEqual(samples.map(({ pts, dts, duration }) => ({ pts, dts, duration })), [
        { pts: 135000, dts: 126000, duration: 9000 },
        { pts: 144000, dts: 135000, duration: 9000 }
      ]);
    });
  }
}

it("keeps HLS packet positions relative to their own segment while preserving bytes and timestamps", () => {
  const playlist = new TextEncoder().encode([
    "#EXTM3U", "#EXT-X-TARGETDURATION:1", "#EXTINF:0.2,", "0.ts", "#EXTINF:0.2,", "1.ts", "#EXT-X-ENDLIST", ""
  ].join("\n"));
  const options = { showPackets: true, resolveResource: (uri: string) => segments[Number(uri.split(".")[0])]! };
  const plugin = hlsAst();
  const samples = plugin.parse(playlist, options).tracks[0]!.samples;
  const baseline = segments.flatMap(bytes => parseMpegTs(bytes).tracks[0]!.samples);
  assert.deepEqual(samples.map(sample => sample.offset), positions.flat());
  assert.deepEqual(samples.map(sample => sample.data), baseline.map(sample => sample.data));
  assert.deepEqual(plugin.probe(playlist, options).packets?.map(({ pos, pts, dts, duration }) => ({ pos, pts, dts, duration })),
    baseline.map((sample, index) => ({ pos: String(positions.flat()[index]), pts: sample.pts, dts: sample.dts, duration: sample.duration })));
});
