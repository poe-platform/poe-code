import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts, createMediaAstRegistry, serializeSubtitleDocument } from "./containers/adapters.js";

it("detects JACOsub by content and honors tick rates and shifts", () => {
  const registry = createMediaAstRegistry(allMediaAsts());
  for (const rate of [30, 60]) {
    const bytes = new TextEncoder().encode(`#T ${rate}\r\n#S 0:00:00.00\r\n@15 @45 JL First\\nline\r\n@60 @105 JL Second\r\n`);
    const plugin = registry.detect(bytes, "unknown.txt");
    assert.equal(plugin?.id, "jacosub");
    const doc = plugin!.parse(bytes);
    assert.deepEqual(doc.tracks[0]!.samples.map(s => [s.pts, s.pts + s.duration]),
      rate === 30 ? [[50, 150], [200, 350]] : [[25, 75], [100, 175]]);
    assert.equal(doc.durationSeconds, 105 / rate);
    assert.equal(new TextDecoder().decode(doc.tracks[0]!.samples[0]!.data), "JL First\\nline");
    assert.throws(() => plugin!.serialize(doc), /not supported/);
  }
  const plugin = registry.findById("jacosub")!;
  const shifted = plugin.parse(new TextEncoder().encode("#TIMERES 60\n#SHIFT -0:00:00.15\n0:00:01.00 0:00:02.00 JR Right\n"));
  assert.equal(shifted.tracks[0]!.samples[0]!.pts, 75);
  assert.equal(shifted.tracks[0]!.samples[0]!.duration, 100);
  assert.equal(plugin.detect(new TextEncoder().encode("not subtitles")), false);
  assert.throws(() => plugin.parse(new TextEncoder().encode("#T 0\n@15 @45 JL Text\n")), /tick rate/);
});

// FFmpeg n7.0.2 jacosubdec.c read_ts truncates signed ticks into a 1/100 clock.
for (const [header, cue, pts, duration, startTime, endTime] of [
  ["#T 30", "@15 @45 JL First", 50, 100, "00:00.500", "00:01.500"],
  ["#T 30", "@2 @4 JL Fraction", 6, 7, "00:00.060", "00:00.130"],
  ["#T 60", "0:00:01.01 0:00:02.02 JL Clock", 101, 102, "00:01.010", "00:02.030"],
  ["#T 30\n#S -0:00:00.03", "@1 @4 JL Shift", -6, 9, undefined, undefined]
] as const) {
  it(`probes native JACOsub packet units for ${cue}`, () => {
    const plugin = createMediaAstRegistry(allMediaAsts()).findById("jacosub")!;
    const bytes = new TextEncoder().encode(`${header}\n${cue}\n`);
    const probe = plugin.probe(bytes, { showPackets: true });
    assert.equal(probe.streams[0]!.time_base, "1/100");
    assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.dts, packet.duration]),
      [[pts, pts, duration]]);
    assert.equal(probe.packets![0]!.pts_time, (pts / 100).toFixed(6));
    assert.equal(probe.packets![0]!.duration_time, (duration / 100).toFixed(6));
    if (startTime !== undefined) {
      const converted = new TextDecoder().decode(serializeSubtitleDocument(plugin.parse(bytes), "webvtt"));
      assert.ok(converted.includes(`${startTime} --> ${endTime}`), converted);
    }
  });
}
