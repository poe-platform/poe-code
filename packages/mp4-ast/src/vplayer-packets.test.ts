import assert from "node:assert/strict";
import { it } from "node:test";
import { vplayerAst } from "./containers/vplayer.js";
import { serializeSubtitleDocument } from "./containers/adapters.js";

// FFmpeg n7.0.2 vplayerdec.c queues the text after the timestamp unchanged.
for (const newline of ["\n", "\r\n", ""]) {
  it(`preserves VPlayer packet payloads with ${JSON.stringify(newline)} endings`, () => {
    const payloads = ["First|line", "Last & final", "Closing"];
    const lines = payloads.map((text, index) => `0:00:0${[1, 3, 6][index]}:${text}${index < 2 ? newline || "\n" : newline}`);
    const bytes = new TextEncoder().encode(lines.join(""));
    const plugin = vplayerAst();
    const probe = plugin.probe(bytes, { showPackets: true });
    let offset = 0;
    for (const [index, packet] of probe.packets!.entries()) {
      const expected = new TextEncoder().encode(payloads[index]!);
      assert.equal(packet.pos, String(offset));
      assert.equal(packet.size, String(expected.length));
      assert.deepEqual(probe.packetData?.get(`${packet.pos}:${packet.size}`), expected);
      offset += new TextEncoder().encode(lines[index]!).length;
    }
    assert.deepEqual(plugin.parse(bytes, { decodeSubtitles: false }).tracks[0]!.samples.map(sample =>
      new TextDecoder().decode(sample.data)), payloads);
    assert.deepEqual(plugin.parse(bytes).tracks[0]!.samples.map(sample =>
      new TextDecoder().decode(sample.data)), ["First\nline", "Last & final", "Closing"]);
    assert.equal(plugin.probe(bytes).packetData, undefined);
  });
}

it("retains non-UTF8 VPlayer payload bytes", () => {
  const bytes = new Uint8Array([...new TextEncoder().encode("0:00:01:"), 0xe9, 0x7c, 0xff, 13, 10]);
  const probe = vplayerAst().probe(bytes, { showPackets: true });
  assert.equal(probe.packets![0]!.size, "3");
  assert.deepEqual(probe.packetData?.get("0:3"), new Uint8Array([0xe9, 0x7c, 0xff]));
});

it("retains empty timed packets without rendering empty captions", () => {
  const bytes = new TextEncoder().encode("0:00:01:Hello world\n0:00:03:\n0:00:05:\n0:00:07:Second line\n0:00:09:\n");
  const plugin = vplayerAst();
  const probe = plugin.probe(bytes, { showPackets: true, showFrames: true });
  assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.duration, packet.size]), [
    [100, 200, "11"], [300, 200, "0"], [500, 200, "0"], [700, 200, "11"], [900, -1, "0"]
  ]);
  for (const packet of probe.packets!.filter(packet => packet.size === "0")) {
    assert.deepEqual(probe.packetData?.get(`${packet.pos}:0`), new Uint8Array());
  }
  assert.equal(probe.frames!.length, 2);
  assert.equal(new TextDecoder().decode(serializeSubtitleDocument(plugin.parse(bytes), "srt")),
    "1\n00:00:01,000 --> 00:00:03,000\nHello world\n\n2\n00:00:07,000 --> 00:00:09,000\nSecond line\n\n");
});

it("keeps decoded VPlayer line breaks in SRT and WebVTT conversion", () => {
  const bytes = new TextEncoder().encode("0:00:01:First|line\n0:00:03:Last & final\n0:00:06:\n");
  const doc = vplayerAst().parse(bytes);
  assert.equal(new TextDecoder().decode(serializeSubtitleDocument(doc, "srt")),
    "1\n00:00:01,000 --> 00:00:03,000\nFirst\nline\n\n2\n00:00:03,000 --> 00:00:06,000\nLast & final\n\n");
  assert.equal(new TextDecoder().decode(serializeSubtitleDocument(doc, "webvtt")),
    "WEBVTT\n\n00:01.000 --> 00:03.000\nFirst\nline\n\n00:03.000 --> 00:06.000\nLast & final\n");
});

it("keeps decoded VPlayer frame sizes separate from raw packet sizes", () => {
  const bytes = new Uint8Array([...new TextEncoder().encode("0:00:01:"), 0xe9, 0x7c, 0xff, 10]);
  const plugin = vplayerAst();
  const probe = plugin.probe(bytes, { showPackets: true, showFrames: true });
  assert.equal(probe.packets![0]!.size, "3");
  assert.equal(probe.frames![0]!.pkt_size, String(plugin.parse(bytes).tracks[0]!.samples[0]!.size));
});
