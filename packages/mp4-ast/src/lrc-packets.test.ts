import assert from "node:assert/strict";
import { it } from "node:test";
import { lrcAst } from "./containers/lrc.js";

// FFmpeg n7.0.2 lrcdec.c read_line drops CR and retains LF in queued packets.
for (const newline of ["\n", "\r\n"]) {
  it(`retains LRC packet line endings ${JSON.stringify(newline)} without changing captions`, () => {
    const bytes = new TextEncoder().encode([
      "[ar:Café]", "[00:03.00]Second", "[00:01.00][00:02.00]First", "[00:04.00]"
    ].join(newline) + newline);
    const plugin = lrcAst();
    const expected = ["First\n", "First\n", "Second\n", "\n"].map(text => new TextEncoder().encode(text));
    const doc = plugin.parse(bytes, { decodeSubtitles: false });
    assert.deepEqual(doc.tracks[0]!.samples.map(sample => sample.data), expected);
    const probe = plugin.probe(bytes, { showPackets: true });
    assert.deepEqual(probe.packets!.map(packet => packet.size), ["6", "6", "7", "1"]);
    for (const [index, packet] of probe.packets!.entries()) {
      assert.deepEqual(probe.packetData?.get(`${packet.pos}:${packet.size}`), expected[index]);
    }
    assert.equal(probe.format.tags?.artist, "Café");
    assert.deepEqual(plugin.parse(bytes).tracks[0]!.samples.map(sample => new TextDecoder().decode(sample.data)),
      ["First", "First", "Second", ""]);
    assert.equal(new TextDecoder().decode(plugin.serialize(plugin.parse(bytes))),
      "[ar:Café]\n\n[00:01.00]First\n[00:02.00]First\n[00:03.00]Second\n[00:04.00]\n");
    assert.equal(plugin.probe(bytes).packetData, undefined);
  });
}

it("preserves non-UTF8 LRC packet bytes and separate source positions", () => {
  const prefix = new TextEncoder().encode("[00:01.00]");
  const bytes = new Uint8Array([...prefix, 0xe9, 13, 10, ...prefix, 0xff, 13, 10]);
  const probe = lrcAst().probe(bytes, { showPackets: true });
  assert.deepEqual(probe.packets!.map(packet => [packet.pos, packet.size]), [["0", "2"], ["13", "2"]]);
  assert.deepEqual(probe.packetData?.get("0:2"), new Uint8Array([0xe9, 10]));
  assert.deepEqual(probe.packetData?.get("13:2"), new Uint8Array([0xff, 10]));
});

it("keeps UTF8 lyrics and their LF after a BOM and skipped timestamp prefixes", () => {
  const bytes = new TextEncoder().encode("\uFEFF[00:01.00] [[:.-12]] \tCafé\r\n");
  const probe = lrcAst().probe(bytes, { showPackets: true });
  assert.equal(probe.packets![0]!.size, "6");
  assert.deepEqual(probe.packetData?.get("0:6"), new TextEncoder().encode("Café\n"));
});
