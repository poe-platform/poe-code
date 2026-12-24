import assert from "node:assert/strict";
import { it } from "node:test";
import { realtextAst } from "./containers/realtext.js";
import { serializeSubtitleDocument } from "./containers/adapters.js";

for (const [header, payloads, timing, captions] of [
  ["<window>", ['<time begin="1.00" end="2.00">First', '<time begin="3.00" end="4.00">Second</window>'],
    [[100, 100], [300, 100]], ["First", "Second"]],
  ['<window type="generic" version="1.2">', ["\n",
    '<time begin="00:00:01.00" end="00:00:02.00"/><clear/>Hello world\n',
    '<time begin="00:00:03.00" end="00:00:04.50"/><clear/>Second line\n</window>\n'],
    [[0, undefined], [100, 100], [300, 150]], ["Hello world", "Second line "]],
  ["<window>", ['<time begin="1" end="2"><clear/>', '<time begin="3" end="4">é<br/>猫 &amp;</window>'],
    [[100, 100], [300, 100]], ["é\n猫 &amp;"]]
] as const) {
  it(`retains RealText packet markup independently of ${captions.join(" / ")} captions`, () => {
    const bytes = new TextEncoder().encode(header + payloads.join(""));
    const plugin = realtextAst();
    const probe = plugin.probe(bytes, { showPackets: true });
    assert.equal(probe.streams[0]!.codec_name, "realtext");
    assert.equal(plugin.parse(bytes, { decodeSubtitles: false }).tracks[0]!.codecDescriptions[0]!.codecName, "realtext");
    assert.equal(plugin.parse(bytes).tracks[0]!.codecDescriptions[0]!.codecName, "text");
    assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.duration]), timing);
    assert.deepEqual(probe.packets!.map(packet => Number(packet.size)),
      payloads.map(payload => new TextEncoder().encode(payload).length));
    for (const [index, packet] of probe.packets!.entries()) {
      const data = probe.packetData!.get(`${packet.pos}:${packet.size}`)!;
      assert.deepEqual(data, new TextEncoder().encode(payloads[index]!));
      assert.equal(data.buffer, bytes.buffer);
    }
    assert.deepEqual(plugin.parse(bytes).tracks[0]!.samples.map(sample => new TextDecoder().decode(sample.data)), captions);
    assert.equal(plugin.probe(bytes).packetData, undefined);
    assert.deepEqual(plugin.parse(bytes, { decodeSubtitles: false }).tracks[0]!.samples.map(sample => sample.data),
      payloads.map(payload => new TextEncoder().encode(payload)));
  });
}

it("sorts retained RealText packets without confusing equal-sized payloads", () => {
  const late = '<time begin="3" end="4">Later';
  const early = '<time begin="1" end="2">First';
  const bytes = new TextEncoder().encode(`<window>${late}${early}<time begin="5" end="6">Last</window>`);
  const probe = realtextAst().probe(bytes, { showPackets: true });
  assert.deepEqual(probe.packets!.slice(0, 2).map(packet => [packet.pts, packet.pos,
    new TextDecoder().decode(probe.packetData!.get(`${packet.pos}:${packet.size}`))]),
  [[100, String(8 + late.length), early], [300, "8", late]]);
  assert.equal(new TextDecoder().decode(serializeSubtitleDocument(realtextAst().parse(bytes), "webvtt")),
    "WEBVTT\n\n00:01.000 --> 00:02.000\nFirst\n\n00:03.000 --> 00:04.000\nLater\n\n00:05.000 --> 00:06.000\nLast\n");
});

it("retains non-UTF8 RealText payload bytes without re-encoding", () => {
  const header = new TextEncoder().encode('<window><time begin="1" end="2">');
  const tail = new TextEncoder().encode('</window>\r\n');
  const bytes = new Uint8Array([...header, 0x80, 0xff, ...tail]);
  const probe = realtextAst().probe(bytes, { showPackets: true });
  const packet = probe.packets![0]!;
  assert.equal(packet.pos, "8");
  assert.equal(packet.size, String(bytes.length - 8));
  assert.deepEqual(probe.packetData!.get(`${packet.pos}:${packet.size}`), bytes.subarray(8));
});

it("keeps decoded RealText frame reporting separate from demuxed packets", () => {
  const bytes = new TextEncoder().encode('<window>\n<time begin="1" end="2"><clear/>' +
    '<time begin="3" end="4">Caption</window>');
  const probe = realtextAst().probe(bytes, { showPackets: true, showFrames: true });
  assert.equal(probe.packets!.length, 3);
  assert.deepEqual(probe.frames!.map(frame => [frame.pts, frame.pkt_size]), [[300, "7"]]);
});
