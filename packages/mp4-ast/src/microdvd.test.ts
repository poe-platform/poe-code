import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts, createMediaAstRegistry, serializeSubtitleDocument } from "./containers/adapters.js";

it("detects MicroDVD and uses its declared frame rate without emitting the header", () => {
  const bytes = new TextEncoder().encode("{1}{1}25.000\n{31}{70}First line|continuation\n{85}{125}Last & final\n");
  const registry = createMediaAstRegistry(allMediaAsts());
  const plugin = registry.detect(bytes, "input.sub");
  assert.equal(plugin?.id, "microdvd");
  const doc = plugin!.parse(bytes);
  assert.deepEqual(doc.tracks[0]!.samples.map(s => [s.pts / doc.tracks[0]!.timescale, s.duration / doc.tracks[0]!.timescale]), [[1.24, 1.56], [3.4, 1.6]]);
  assert.equal(new TextDecoder().decode(plugin!.serialize(doc)), "{31}{70}First line|continuation\n{85}{125}Last & final\n");
  assert.ok(serializeSubtitleDocument(doc, "webvtt").length > 0);
});

for (const rate of [24, 29.97, 50]) {
  it(`honors ${rate} fps with a zero-frame header and CRLF`, () => {
    const plugin = createMediaAstRegistry(allMediaAsts()).findById("microdvd")!;
    const doc = plugin.parse(new TextEncoder().encode(`{0}{0}${rate}\r\n{30}{90}Caption\r\n`));
    assert.equal(doc.tracks[0]!.timescale, rate);
    assert.equal(doc.tracks[0]!.samples.length, 1);
    assert.equal(doc.durationSeconds, 90 / rate);
    assert.equal(new TextDecoder().decode(plugin.serialize(doc)), "{30}{90}Caption\n");
  });
}

it("does not detect unrelated .sub contents or transcode SRT into MicroDVD", () => {
  const registry = createMediaAstRegistry(allMediaAsts());
  assert.equal(registry.detect(new TextEncoder().encode("not subtitles"), "input.sub"), undefined);
  const srt = registry.findById("srt")!.parse(new TextEncoder().encode("1\n00:00:01,000 --> 00:00:02,000\nHello\n"));
  assert.throws(() => registry.findById("microdvd")!.serialize(srt), /stream copy/);
});

// Packet-position projections recorded from native FFprobe 6.1.1 and WASM 8.0.1
// (UTF-8), and native FFprobe 7.0.2 (multiline, CRLF, and reordered cues).
for (const { name, input, positions } of [
  { name: "UTF-8", input: "{1}{1}25\n{25}{70}Alpha café\n{100}{150}Beta\n", positions: ["9", "29"] },
  { name: "multiline", input: "{1}{1}25\n{25}{50}First|line\n{75}{100}Second\n", positions: ["9", "28"] },
  { name: "CRLF", input: "{1}{1}25\r\n{25}{50}First|line\r\n{75}{100}Second\r\n", positions: ["10", "30"] },
  { name: "reordered", input: "{75}{}Last\n{25}{}First\n", positions: ["11", "0"] }
]) {
  it(`preserves recorded MicroDVD packet positions for ${name}`, () => {
    const plugin = createMediaAstRegistry(allMediaAsts()).findById("microdvd")!;
    const bytes = new TextEncoder().encode(input);
    const probe = plugin.probe(bytes, { showPackets: true });
    assert.deepEqual(probe.packets!.map(packet => packet.pos), positions);
  });
}
