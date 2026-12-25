import assert from "node:assert/strict";
import { it } from "node:test";
import { aqtitleAst } from "./containers/aqtitle.js";

// FFprobe 6.1.1 and upstream WASM 8.0.1 record the byte after the frame line.
const input = "-->> 25\nAlpha café\n\n-->> 100\nBeta\n\n-->> 150\n";
for (const [name, text, positions, payloads] of [
  ["UTF-8", input, ["8", "30"], ["Alpha café", "Beta"]],
  ["multiline CRLF", input.replace("café", "café\nEncore").replaceAll("\n", "\r\n"),
    ["9", "42"], ["Alpha café\nEncore", "Beta"]],
  ["UTF-8 BOM", "\uFEFF" + input, ["11", "33"], ["Alpha café", "Beta"]]
] as const) {
  it(`retains AQTitle source packet positions for ${name}`, () => {
    const bytes = new TextEncoder().encode(text);
    const plugin = aqtitleAst();
    const probe = plugin.probe(bytes, { showPackets: true });
    assert.deepEqual(probe.packets!.map(packet => packet.pos), positions);
    const samples = plugin.parse(bytes).tracks[0]!.samples;
    assert.deepEqual(samples.map(sample => new TextDecoder().decode(sample.data)), payloads);
    assert.deepEqual(samples.map(sample => [sample.pts, sample.duration]), [[25, 75], [100, 50]]);
  });
}
