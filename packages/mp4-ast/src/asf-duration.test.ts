import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { asfAst } from "./containers/asf.js";
import { createSyntheticMp4, probeMp4 } from "./index.js";
import fixture from "./fixtures/asf-duration.json" with { type: "json" };

it("omits unknown ASF WMV2 packet durations while retaining editing timings", () => {
  const bytes = Buffer.from(fixture.input, "base64");
  const plugin = asfAst();
  const probe = plugin.probe(bytes, { showPackets: true });
  assert.deepEqual(probe.streams.map(({ codec_name, time_base }) => ({ codec_name, time_base })), fixture.streams);
  assert.deepEqual(probe.packets!.map(({ pts, dts, size, duration, duration_time }) =>
    JSON.parse(JSON.stringify({ pts, dts, size, duration, duration_time }))), fixture.packets);
  assert.deepEqual(plugin.parse(bytes).tracks[0]!.samples.map(sample => sample.duration), [40, 40, 40, 40]);
});

it("keeps known packet durations in MP4 and ASF audio", () => {
  const mp4 = probeMp4(createSyntheticMp4({ frameCount: 3 }), { showPackets: true });
  const bytes = readFileSync(new URL("./fixtures/probe-containers/wmv.asf", import.meta.url));
  const asf = asfAst().probe(bytes, { showPackets: true });
  const packets = [...mp4.packets!, ...asf.packets!.filter(packet => packet.codec_type === "audio")];
  assert.ok(packets.length > 3);
  for (const packet of packets) {
    assert.ok(packet.duration! > 0);
    assert.ok(Number(packet.duration_time) > 0);
  }
});
