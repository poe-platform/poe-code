import assert from "node:assert/strict";
import { it } from "node:test";
import { realtextAst } from "./index.js";
import { serializeSubtitleDocument } from "./containers/adapters.js";

for (const [begin, end, start, finish] of [
  ["0:01.2", "0:02.3", 102, 203],
  ["1.234", "2.789", 334, 989],
  ["1.25", "2.75", 125, 275],
  ["0:01:01.2", "0:01:02.3", 6102, 6203],
  ["1.002", "2.003", 102, 203],
  ["1", "2", 100, 200]
] as const) {
  it(`reads RealText ${begin} to ${end} using centisecond counts`, () => {
    const bytes = new TextEncoder().encode(
      `<window><time begin="${begin}" end="${end}"><clear/>Alpha</window>`
    );
    const doc = realtextAst().parse(bytes);
    assert.equal(doc.timescale, 100);
    assert.equal(doc.tracks[0]!.timescale, 100);
    assert.equal(doc.duration, finish);
    assert.equal(doc.durationSeconds, finish / 100);
    assert.deepEqual(doc.tracks[0]!.samples.map(sample => [
      sample.pts, sample.dts, sample.duration, new TextDecoder().decode(sample.data)
    ]), [[start, start, finish - start, "Alpha"]]);
  });
}

it("probes native RealText packet units while preserving decoded timing", () => {
  const bytes = new TextEncoder().encode(
    '<window><time begin="1.00" end="2.00">First' +
    '<time begin="3.00" end="4.00">Second</window>'
  );
  const plugin = realtextAst();
  const probe = plugin.probe(bytes, { showPackets: true });
  // FFmpeg 7.0.2 realtextdec.c uses a 1/100 time base.
  assert.equal(probe.streams[0]!.time_base, "1/100");
  assert.deepEqual(probe.packets!.map(packet => [
    packet.pts, packet.dts, packet.duration, packet.pts_time, packet.dts_time, packet.duration_time
  ]), [
    [100, 100, 100, "1.000000", "1.000000", "1.000000"],
    [300, 300, 100, "3.000000", "3.000000", "1.000000"]
  ]);
  assert.equal(new TextDecoder().decode(serializeSubtitleDocument(plugin.parse(bytes), "webvtt")),
    "WEBVTT\n\n00:01.000 --> 00:02.000\nFirst\n\n00:03.000 --> 00:04.000\nSecond\n");
});
