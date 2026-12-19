import assert from "node:assert/strict";
import { it } from "node:test";
import { jacosubAst } from "./containers/jacosub.js";

// FFmpeg n7.0.2 jacosubdec.c queues the complete timed line, including its newline.
for (const newline of ["\n", "\r\n", ""]) {
  it(`preserves JACOsub packet bytes with ${JSON.stringify(newline)} endings`, () => {
    const header = new TextEncoder().encode("#T 30\n# caption café\n");
    const payloads = [
      new TextEncoder().encode(`@15 @45 JL First\\nline${newline || "\n"}`),
      new TextEncoder().encode(`@60\t@105 JL Last  & café${newline}`)
    ];
    const input = new Uint8Array([...header, ...payloads[0]!, ...payloads[1]!]);
    const plugin = jacosubAst();
    const samples = plugin.parse(input, { decodeSubtitles: false }).tracks[0]!.samples;
    assert.deepEqual(samples.map(sample => sample.data), payloads);
    const probe = plugin.probe(input, { showPackets: true });
    assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.dts, packet.duration]),
      [[50, 50, 100], [200, 200, 150]]);
    let offset = header.length;
    for (const [index, payload] of payloads.entries()) {
      const packet = probe.packets![index]!;
      assert.equal(packet.pos, String(offset));
      assert.equal(packet.size, String(payload.length));
      assert.deepEqual(probe.packetData!.get(`${packet.pos}:${packet.size}`), payload);
      offset += payload.length;
    }
    assert.equal(plugin.probe(input).packetData, undefined);
    assert.deepEqual(plugin.parse(input).tracks[0]!.samples.map(sample =>
      new TextDecoder().decode(sample.data)), ["JL First\\nline", "JL Last & café"]);
  });
}

it("retains non-UTF8 JACOsub packet bytes", () => {
  const payload = new Uint8Array([...new TextEncoder().encode("@15 @45 JL "), 0xe9, 0xff, 10]);
  const probe = jacosubAst().probe(payload, { showPackets: true });
  const packet = probe.packets![0]!;
  assert.equal(packet.size, String(payload.length));
  assert.deepEqual(probe.packetData!.get(`${packet.pos}:${packet.size}`), payload);
});
