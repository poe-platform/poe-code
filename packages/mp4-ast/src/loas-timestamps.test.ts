import assert from "node:assert/strict";
import { it } from "node:test";
import { latmAst } from "./containers/latm.js";
import fixture from "./fixtures/loas-timestamps.json" with { type: "json" };

it("omits unknown raw LOAS packet timestamps while retaining editing timing", () => {
  const bytes = Buffer.from(fixture.input, "base64");
  const plugin = latmAst();
  const probe = plugin.probe(bytes, { showPackets: true });
  assert.deepEqual(probe.packets, fixture.packets);
  assert.deepEqual(probe.streams.map(({ codec_name, sample_rate, channels, time_base }) =>
    ({ codec_name, sample_rate, channels, time_base })), fixture.streams);
  const doc = plugin.parse(bytes, { decodeAudio: false });
  assert.deepEqual(doc.tracks[0]!.samples.map(({ pts, dts, duration }) =>
    ({ pts, dts, duration })), [0, 655360, 1310720].map(pts => ({ pts, dts: pts, duration: 655360 })));
  assert.deepEqual(Buffer.from(plugin.serialize(doc)), bytes);
});

// FFprobe 6.1.1: repeat the final silent packet across the raw demux read boundary.
for (const repeats of [44, 45]) it(`reports LOAS timing after the first demux read (${repeats} repeats)`, () => {
  const input = Buffer.from(fixture.input, "base64");
  const bytes = Buffer.concat([input, ...Array.from({ length: repeats }, () => input.subarray(-10))]);
  const packets = latmAst().probe(bytes, { showPackets: true }).packets!;
  assert.equal(packets.length, 3 + repeats);
  for (const [index, packet] of packets.entries()) {
    assert.equal(packet.pts, repeats === 45 ? index * 655360 : undefined);
    assert.equal(packet.dts, packet.pts);
    assert.equal(packet.duration, repeats === 45 ? 655360 : undefined);
  }
});
