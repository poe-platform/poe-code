import assert from "node:assert/strict";
import { it } from "node:test";
import { y4mAst } from "./containers/adapters.js";
import { concatBytes, encodeUtf8 } from "./binary.js";

// Recorded FFmpeg n7 results: the legacy table skips 422P10, then matches 422.
for (const [width, height, size] of [[5, 3, 33], [4, 2, 16], [3, 3, 21]] as const) {
  it(`probes both ${width}x${height} legacy 422P10 packets without copying payloads`, () => {
    const input = concatBytes([
      encodeUtf8(`YUV4MPEG2 W${width} H${height} F25:1 Ip A1:1 XYSCSS=422P10\n`),
      ...[128, 129].flatMap(value => [encodeUtf8("FRAME\n"), new Uint8Array(size).fill(value)])
    ]);
    const probe = y4mAst().probe(input, {
      showPackets: true,
      limits: { maxMemoryBytes: 1048576, maxCpuMs: 1000, maxInputBytes: input.length }
    });
    assert.equal(probe.streams[0]!.pix_fmt, "yuv422p");
    assert.equal(probe.streams[0]!.nb_read_packets, "2");
    assert.deepEqual(probe.packets!.map(packet => [packet.pos, packet.size]), [
      ["50", String(size)], [String(56 + size), String(size)]
    ]);
    for (const [index, packet] of probe.packets!.entries()) {
      const data = probe.packetData!.get(`${packet.pos}:${packet.size}`)!;
      assert.equal(data.buffer, input.buffer);
      assert.equal(data.byteOffset, input.byteOffset + Number(packet.pos));
      assert.deepEqual(data, new Uint8Array(size).fill(128 + index));
    }
  });
}

for (const [tags, pixFmt, size, format] of [
  ["XYSCSS=422P12", "yuv422p12le", 42, 127],
  ["XYSCSS=422P12suffix", "yuv422p12le", 42, 127],
  ["XYSCSS=422P10suffix", "yuv422p", 21, 4],
  ["XYSCSS=422p12", "yuv422p", 21, 4],
  ["XYSCSS=444suffix", "yuv444p", 27, 5],
  ["C422p10 XYSCSS=422P10", "yuv422p10le", 42, 64],
  ["XYSCSS=422P10 C422p10", "yuv422p10le", 42, 64],
  ["C420jpeg XYSCSS=422P10", "yuv420p", 17, 0],
  ["XYSCSS=422P10 C420jpeg", "yuv420p", 17, 0]
] as const) {
  it(`selects ${pixFmt} for ${tags}`, () => {
    const header = encodeUtf8(`YUV4MPEG2 W3 H3 F25:1 ${tags}\n`);
    const input = concatBytes([header, ...[128, 129].flatMap(value => [
      encodeUtf8("FRAME\n"), Uint8Array.from({ length: size }, (_, i) => size === 42 && i % 2 ? 0 : value)
    ])]);
    const ast = y4mAst();
    const probe = ast.probe(input, { showPackets: true });
    assert.equal(probe.streams[0]!.pix_fmt, pixFmt);
    assert.deepEqual(probe.packets!.map(packet => [packet.pos, packet.size]), [
      [String(header.length + 6), String(size)], [String(header.length + size + 12), String(size)]
    ]);
    const track = ast.parse(input).tracks[0]!;
    assert.equal(track.demuxError, undefined);
    assert.deepEqual(track.decodedVideoFrames!.map(frame => frame.native!.format), [format, format]);
  });
}
