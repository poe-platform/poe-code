import assert from "node:assert/strict";
import { it } from "node:test";
import { gifAst } from "./containers/adapters.js";
import fixtures from "./fixtures/gif-packet-data.json" with { type: "json" };

// GIF89a frame blocks, split according to FFmpeg n7.0.2 gif_parser.c;
// the final packet includes the trailer flushed by libavcodec/parser.c.
for (const { name, parts } of fixtures) {
  it(`exposes original GIF packet views for ${name}`, () => {
    const bytes = Buffer.from(parts.join(""), "hex");
    const ast = gifAst();
    const probe = ast.probe(bytes, { showPackets: true });
    assert.equal(probe.packets!.length, parts.length);
    let position = 0;
    for (const [index, packet] of probe.packets!.entries()) {
      const expected = Buffer.from(parts[index]!, "hex");
      assert.equal(packet.pos, String(position));
      assert.equal(packet.size, String(expected.length));
      const data = probe.packetData?.get(`${packet.pos}:${packet.size}`);
      assert.ok(data);
      assert.deepEqual(Buffer.from(data), expected);
      assert.equal(data.buffer, bytes.buffer);
      assert.equal(data.byteOffset, bytes.byteOffset + position);
      position += expected.length;
    }
    assert.equal(position, bytes.length);
    assert.equal(ast.probe(bytes).packetData, undefined);
  });
}
