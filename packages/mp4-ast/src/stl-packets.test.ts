import assert from "node:assert/strict";
import { it } from "node:test";
import { stlAst } from "./containers/stl.js";
import { serializeSubtitleDocument } from "./containers/adapters.js";

const input = new TextEncoder().encode(
  "00:00:01:25,00:00:02:75,First|line\r\n00:00:03:00,00:00:04:50,Last & final\r\n"
);

it("probes encoded Spruce STL packets without decoding pipe separators", () => {
  const plugin = stlAst();
  const probe = plugin.probe(input, { showPackets: true, decodeSubtitles: true });
  assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.dts, packet.duration, packet.size]), [
    [125, 125, 150, "10"], [300, 300, 150, "12"]
  ]);
  assert.deepEqual(probe.packets!.map(packet => probe.packetData?.get(`${packet.pos}:${packet.size}`)),
    ["First|line", "Last & final"].map(text => new TextEncoder().encode(text)));
  assert.deepEqual(plugin.parse(input, { decodeSubtitles: false }).tracks[0]!.samples.map(sample => sample.data),
    ["First|line", "Last & final"].map(text => new TextEncoder().encode(text)));
  assert.equal(plugin.probe(input).packetData, undefined);
});

it("retains distinct equal-sized STL payloads and non-UTF-8 bytes", () => {
  const bytes = Buffer.concat([
    Buffer.from("$Comment\n00:00:01:00,00:00:02:00,"), Buffer.from([0xe9, 0x7c, 0x80]),
    Buffer.from("\r\n00:00:03:00,00:00:04:00,A|B")
  ]);
  const probe = stlAst().probe(bytes, { showPackets: true });
  assert.deepEqual(probe.packets!.map(packet => Buffer.from(probe.packetData?.get(`${packet.pos}:${packet.size}`) ?? [])),
    [Buffer.from([0xe9, 0x7c, 0x80]), Buffer.from("A|B")]);
});

for (const format of ["srt", "webvtt"] as const) {
  it(`keeps decoded STL line breaks when converting to ${format}`, () => {
    const doc = stlAst().parse(input);
    const expected = format === "srt"
      ? "1\n00:00:01,250 --> 00:00:02,750\nFirst\nline\n\n2\n00:00:03,000 --> 00:00:04,500\nLast & final\n\n"
      : "WEBVTT\n\n00:01.250 --> 00:02.750\nFirst\nline\n\n00:03.000 --> 00:04.500\nLast & final\n";
    assert.equal(new TextDecoder().decode(serializeSubtitleDocument(doc, format)), expected);
  });
}
