import assert from "node:assert/strict";
import { it } from "node:test";
import { y4mAst } from "./containers/adapters.js";
import { concatBytes, encodeUtf8 } from "./binary.js";

// Recorded FFmpeg n7 alternative-table formats. 422P10 is deliberately absent.
const formats = [
  ["420P9", 60], ["420P10", 62], ["420P12", 123], ["420P14", 125], ["420P16", 45],
  ["422P9", 70], ["422P12", 127], ["422P14", 129], ["422P16", 47],
  ["444P9", 66], ["444P10", 68], ["444P12", 131], ["444P14", 133], ["444P16", 49]
] as const;

for (const [chroma, format] of formats) {
  for (const [width, height] of [[5, 3], [4, 2], [3, 3]] as const) {
    for (const explicit of [undefined, "420jpeg", "444p10"] as const) {
      for (const tags of explicit === undefined ? [`XYSCSS=${chroma}`]
        : [`C${explicit} XYSCSS=${chroma}`, `XYSCSS=${chroma} C${explicit}`]) {
        it(`probes both ${width}x${height} packets with ${tags}`, () => {
          const selected = explicit ?? chroma.toLowerCase();
          const highDepth = selected !== "420jpeg";
          const uvWidth = selected.startsWith("444") ? width : Math.ceil(width / 2);
          const uvHeight = selected.startsWith("420") ? Math.ceil(height / 2) : height;
          const size = (width * height + 2 * uvWidth * uvHeight) * (highDepth ? 2 : 1);
          const header = encodeUtf8(`YUV4MPEG2 W${width} H${height} F25:1 Ip A1:1 ${tags}\n`);
          const input = concatBytes([header, ...[128, 129].flatMap(value => [
            encodeUtf8("FRAME\n"), Uint8Array.from({ length: size }, (_, i) => highDepth && i % 2 ? 0 : value)
          ])]);
          const options = { limits: { maxMemoryBytes: 1048576, maxCpuMs: 1000, maxInputBytes: input.length }, showPackets: true };
          const ast = y4mAst();
          const probe = ast.probe(input, options);
          assert.equal(probe.streams[0]!.pix_fmt, highDepth ? `yuv${selected}le` : "yuv420p");
          assert.equal(probe.streams[0]!.nb_read_packets, "2");
          assert.deepEqual(probe.packets!.map(packet => [packet.pos, packet.size]), [
            [String(header.length + 6), String(size)], [String(header.length + size + 12), String(size)]
          ]);
          for (const packet of probe.packets!) {
            const data = probe.packetData!.get(`${packet.pos}:${packet.size}`)!;
            assert.equal(data.buffer, input.buffer);
            assert.equal(data.byteOffset, input.byteOffset + Number(packet.pos));
            assert.equal(data.length, size);
          }
          const doc = ast.parse(input, options);
          assert.equal(doc.tracks[0]!.decodedVideoFrames![0]!.native!.format,
            explicit === "420jpeg" ? 0 : explicit === "444p10" ? 68 : format);
        });
      }
    }
  }
}

for (const chroma of ["420p10", "420P11", "unknown"]) {
  it(`keeps the default for unrecognized legacy ${chroma}`, () => {
    const input = concatBytes([encodeUtf8(`YUV4MPEG2 W3 H3 F25:1 XYSCSS=${chroma}\n`),
      ...[128, 129].flatMap(value => [encodeUtf8("FRAME\n"), new Uint8Array(17).fill(value)])]);
    const probe = y4mAst().probe(input, { showPackets: true });
    assert.equal(probe.streams[0]!.pix_fmt, "yuv420p");
    assert.deepEqual(probe.packets!.map(packet => packet.size), ["17", "17"]);
  });
}
