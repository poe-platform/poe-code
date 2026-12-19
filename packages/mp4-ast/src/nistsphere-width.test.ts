import assert from "node:assert/strict";
import { it } from "node:test";
import { nistSphereAst } from "./containers/nistsphere.js";

// ASCII width expectations recorded with FFprobe WASM 5.1.4; UTF-8 cases check byte boundaries.
for (const [name, fields, expected] of [
  ["31 bytes", `speaker -s31 ${"A".repeat(31)}\n`, "A".repeat(31)],
  ["32 bytes", `speaker -s32 ${"A".repeat(32)}\n`, "A".repeat(31)],
  ["complete UTF-8", `speaker -s32 ${"é".repeat(15)}AB\n`, "é".repeat(15) + "A"],
  ["split UTF-8", `speaker -s32 ${"é".repeat(16)}\n`, "é".repeat(15) + "\ufffd"],
  ["repeated tokens", `speaker -s32 ${"A".repeat(32)}\nspeaker -s32 ${"B".repeat(32)}\n`, "A".repeat(31) + "B".repeat(31)],
  ["numeric token", `speaker -i ${"1".repeat(32)}\n`, "1".repeat(31)],
  ["whitespace", `speaker -s38 ${"A".repeat(32)} Smith\n`, "A".repeat(31)]
]) {
  it(`limits NIST probe tokens before decoding or appending: ${name}`, () => {
    const bytes = Buffer.alloc(1224);
    bytes.fill(32, 0, 1024);
    bytes.write(`NIST_1A\n   1024\nchannel_count -i 1\nsample_rate -i 8000\nsample_count -i 100\nsample_n_bytes -i 2\nsample_byte_format -s2 01\nsample_coding -s3 pcm\n${fields}end_head\n`);
    bytes.writeInt16LE(-12345, 1024);
    const ast = nistSphereAst();
    assert.deepEqual(ast.probe(bytes).format.tags, { speaker: expected });
    const doc = ast.parse(bytes);
    assert.equal(doc.tracks[0]!.decodedAudio!.channelData[0]![0], -12345 / 32768);
    if (name === "32 bytes") assert.equal(doc.metadata.custom!.speaker, "A".repeat(32));
  });
}
