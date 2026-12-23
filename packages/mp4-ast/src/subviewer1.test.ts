import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts, createMediaAstRegistry, serializeSubtitleDocument } from "./containers/adapters.js";
import { subviewer1Ast } from "./index.js";

for (const hour of ["0", "00"]) {
  it(`reads SubViewer v1 ${hour}-hour markers, skips headers and omits the empty closing cue`, () => {
    const registry = createMediaAstRegistry(allMediaAsts());
    for (const newline of ["\n", "\r\n"]) {
      const bytes = new TextEncoder().encode([
        "******** START SCRIPT ********", `[${hour}:00:01]`, "First", "line",
        `[${hour}:00:03]`, "Second", `[${hour}:00:05]`, ""
      ].join(newline));
      for (const filename of [undefined, "timed.sub", "timed.txt"]) {
        const plugin = registry.detect(bytes, filename);
        assert.equal(plugin?.id, "subviewer1");
        const doc = plugin!.parse(bytes);
        assert.equal(doc.durationSeconds, 5);
        assert.equal(doc.tracks[0]!.codecDescriptions[0]!.codecName, "subviewer1");
        assert.deepEqual(doc.tracks[0]!.samples.map(sample => [sample.pts, sample.duration,
          new TextDecoder().decode(sample.data)]), [[1, 2, "First\nline"], [3, 2, "Second"]]);
        const probe = plugin!.probe(bytes, { showPackets: true });
        assert.equal(probe.format.format_name, "subviewer1");
        assert.equal(probe.streams[0]!.codec_name, "subviewer1");
        assert.equal(probe.streams[0]!.codec_type, "subtitle");
        assert.equal(probe.streams[0]!.time_base, "1/1");
        assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.dts, packet.duration,
          packet.pts_time, packet.duration_time]), [[1, 1, 2, "1.000000", "2.000000"], [3, 3, 2, "3.000000", "2.000000"]]);
        assert.equal(new TextDecoder().decode(serializeSubtitleDocument(doc, "webvtt")),
          "WEBVTT\n\n00:01.000 --> 00:03.000\nFirst\nline\n\n00:03.000 --> 00:05.000\nSecond\n");
      }
    }
  });
}

it("probes headerless SubViewer v1 cues with one- and two-digit hours", () => {
  const plugin = subviewer1Ast();
  for (const hour of ["0", "00", "9", "12"]) {
    for (const closingMarker of [false, true]) {
      const bytes = new TextEncoder().encode(
        `[${hour}:00:01]\nOne\n[${hour}:00:03]\nTwo\n${closingMarker ? `[${hour}:00:05]\n` : ""}`
      );
      const offset = Number(hour) * 3600;
      const doc = plugin.parse(bytes);
      assert.deepEqual(doc.tracks[0]!.samples.map(sample => [sample.pts, sample.duration,
        new TextDecoder().decode(sample.data)]),
      [[offset + 1, 2, "One"], [offset + 3, closingMarker ? 2 : 0, "Two"]]);
      const probe = plugin.probe(bytes, { showPackets: true });
      assert.deepEqual(probe.packets!.map(packet => packet.pts), [offset + 1, offset + 3]);
    }
  }
});

it("keeps SubViewer v1 distinct from other .sub formats", () => {
  const registry = createMediaAstRegistry(allMediaAsts());
  for (const text of ["{25}{70}First|second\n", "00:00:01.00,00:00:03.00\nFirst\n", "[00:xx:01]\nInvalid\n"]) {
    assert.notEqual(registry.detect(new TextEncoder().encode(text), "timed.sub")?.id, "subviewer1");
  }
  assert.equal(subviewer1Ast().parse(new TextEncoder().encode("******** START SCRIPT ********\n")).tracks[0]!.samples.length, 0);
});
