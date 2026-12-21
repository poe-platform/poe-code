import assert from "node:assert/strict";
import { it } from "node:test";
import { gifAst } from "./containers/adapters.js";
import fixtures from "./fixtures/gif-packet-grouping.json" with { type: "json" };

// Recorded FFmpeg n7.0.2: four descriptors without extensions form one parser packet.
for (const kind of ["omitted", "allzero"] as const) {
  it(`keeps GIF descriptor metadata separate from ${kind} parser records`, () => {
    const bytes = Buffer.from(fixtures[kind], "hex");
    const ast = gifAst();
    const result = ast.probe(bytes, { showPackets: true, showFrames: true });
    const count = kind === "omitted" ? 1 : 4;
    const rows = Array.from({ length: count }, (_, index) => ({ pts: index * 10, duration: 10 }));
    assert.deepEqual(result.packets!.map(({ pts, duration }) => ({ pts, duration })), rows);
    assert.deepEqual(result.frames!.map(({ pts, duration }) => ({ pts, duration })), rows);
    assert.equal(result.streams[0]!.nb_frames, "4");
    assert.equal(result.streams[0]!.duration_ts, kind === "omitted" ? 0 : 40);
    assert.equal(result.streams[0]!.nb_read_packets, String(count));
    assert.equal(result.streams[0]!.nb_read_frames, String(count));
    assert.equal(result.packets!.reduce((sum, packet) => sum + Number(packet.size), 0), bytes.length);
    const decoded = ast.parse(bytes);
    assert.equal(decoded.tracks[0]!.samples.length, 4);
    assert.equal(decoded.tracks[0]!.decodedVideoFrames!.length, 4);
  });
}

it("recognizes comment extensions as GIF parser boundaries", () => {
  const bytes = Buffer.from(fixtures.omitted, "hex");
  const headerSize = 13 + 256 * 3;
  const comment = Buffer.from([0x21, 0xfe, 1, 65, 0]);
  const prefixed = Buffer.concat([bytes.subarray(0, headerSize), comment, bytes.subarray(headerSize)]);
  assert.equal(gifAst().probe(prefixed, { showPackets: true }).packets!.length, 4);
  const firstTwoEnd = gifAst().parse(bytes, { decodeFrames: false }).tracks[0]!.samples.slice(0, 2)
    .reduce((sum, packet) => sum + packet.size, 0);
  const middle = Buffer.concat([bytes.subarray(0, firstTwoEnd), comment, bytes.subarray(firstTwoEnd)]);
  assert.deepEqual(gifAst().probe(middle, { showPackets: true }).packets!.map(packet => packet.pts), [0, 10, 20]);
});
