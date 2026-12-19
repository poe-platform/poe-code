import assert from "node:assert/strict";
import { it } from "node:test";
import { cafAst } from "./containers/caf.js";

const fixture = "636166660001000064657363000000000000002040bf4000000000006c70636d00000000000000040000000100000002000000106368616e000000000000000c000100000000000c000000006461746100000000000000140000000003e8232807d01f400bb81b580fa01770";

for (const mask of [3, 12, 0x30, 0x30000]) {
  it(`retains CAF speaker bitmap ${mask} in decoded PCM`, () => {
    const bytes = Buffer.from(fixture, "hex");
    bytes.writeUInt32BE(mask, 68);
    assert.equal(cafAst().parse(bytes).tracks[0]!.decodedAudio!.channelMask, mask);
    assert.equal(cafAst().parse(bytes, { decodeAudio: false }).tracks[0]!.decodedAudio, undefined);
  });
}

for (const [tag, mask] of [[0x10000, 0], [0x10000, 4], [0x10000, 7], [0x10000, 0x40001], [0, 12]]) {
  it(`ignores mismatched or unsupported CAF bitmap ${mask} for tag ${tag}`, () => {
    const bytes = Buffer.from(fixture, "hex");
    bytes.writeUInt32BE(tag!, 64);
    bytes.writeUInt32BE(mask!, 68);
    assert.equal(cafAst().parse(bytes).tracks[0]!.decodedAudio!.channelMask, undefined);
  });
}

// Canonical descriptions from FFmpeg n7.0.2 libavutil/channel_layout.c.
for (const [mask, channels, layout] of [
  [4, 1, "mono"], [3, 2, "stereo"], [11, 3, "2.1"], [7, 3, "3.0"], [259, 3, "3.0(back)"],
  [15, 4, "3.1"], [263, 4, "4.0"], [51, 4, "quad"], [1539, 4, "quad(side)"],
  [271, 5, "4.1"], [55, 5, "5.0"], [1543, 5, "5.0(side)"], [63, 6, "5.1"], [1551, 6, "5.1(side)"],
  [1799, 6, "6.0"], [1731, 6, "6.0(front)"], [311, 6, "hexagonal"],
  [1807, 7, "6.1"], [319, 7, "6.1(back)"], [1739, 7, "6.1(front)"],
  [1591, 7, "7.0"], [1735, 7, "7.0(front)"], [1599, 8, "7.1"], [255, 8, "7.1(wide)"],
  [1743, 8, "7.1(wide-side)"], [1847, 8, "octagonal"], [184371, 8, "cube"],
  [20495, 6, "3.1.2"], [20543, 8, "5.1.2"], [22079, 10, "7.1.2"],
  [184383, 10, "5.1.4"], [185919, 12, "7.1.4"], [186111, 14, "9.1.4"],
  [12, 2, "2 channels (FC+LFE)"], [0x30, 2, "2 channels (BL+BR)"], [0x30000, 2, "2 channels (TBC+TBR)"],
  [0, 2, undefined], [4, 2, undefined], [7, 2, undefined], [0x40001, 2, undefined]
] as const) {
  it(`describes CAF stream bitmap ${mask} with ${channels} channels`, () => {
    const bytes = Buffer.concat([Buffer.from(fixture, "hex").subarray(0, 92), Buffer.alloc(channels * 8)]);
    bytes.writeUInt32BE(channels * 2, 36);
    bytes.writeUInt32BE(channels, 44);
    bytes.writeUInt32BE(mask, 68);
    bytes.writeBigInt64BE(BigInt(4 + channels * 8), 80);
    const ast = cafAst();
    for (const decodeAudio of [false, true]) {
      assert.equal(ast.parse(bytes, { decodeAudio }).tracks[0]!.codecDescriptions[0]!.channelLayout, layout);
    }
    assert.equal(ast.probe(bytes).streams[0]!.channel_layout, layout);
  });
}

for (const filename of ["in.caf", "-", "pipe:", "pipe:0"]) {
  for (const [tag, mask, layout] of [
    [0x10000, 3, "stereo"], [0x10000, 12, "2 channels (FC+LFE)"],
    [0x00650002, 0, "stereo"], [0x00640001, 3, undefined], [0, 3, undefined]
  ] as const) {
    it(`applies CAF tag ${tag} and bitmap ${mask} only when reachable via ${filename}`, () => {
      const bytes = Buffer.from(fixture, "hex");
      bytes.writeUInt32BE(tag, 64);
      bytes.writeUInt32BE(mask, 68);
      const ast = cafAst();
      assert.equal(ast.probe(bytes, { filename }).streams[0]!.channel_layout, layout);
      const trailing = Buffer.concat([bytes.subarray(0, 52), bytes.subarray(76), bytes.subarray(52, 76)]);
      assert.equal(ast.probe(trailing, { filename }).streams[0]!.channel_layout, filename === "in.caf" ? layout : undefined);
      const omitted = Buffer.concat([bytes.subarray(0, 52), bytes.subarray(76)]);
      assert.equal(ast.probe(omitted, { filename }).streams[0]!.channel_layout, undefined);
    });
  }
}
