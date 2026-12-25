import assert from "node:assert/strict";
import { it } from "node:test";
import { parseSubtitleDocument, srtAst } from "./containers/adapters.js";

// Recorded FFprobe 6.1.1 and upstream WASM 8.0.1: positions locate timing lines.
const input = "1\n00:00:01,250 --> 00:00:02,750\nAlpha café\n\n2\n00:00:04,000 --> 00:00:05,500\nBeta\n\n";
for (const [name, text, positions, payloads] of [
  ["UTF-8", input, ["2", "47"], ["Alpha café", "Beta"]],
  ["multiline CRLF", input.replace("café", "café\nEncore").replaceAll("\n", "\r\n"), ["3", "60"], ["Alpha café\nEncore", "Beta"]],
  ["UTF-8 BOM", "\uFEFF" + input, ["5", "50"], ["Alpha café", "Beta"]]
] as const) {
  it(`retains SubRip source packet positions for ${name}`, () => {
    const bytes = new TextEncoder().encode(text);
    const probe = srtAst().probe(bytes, { showPackets: true });
    assert.deepEqual(probe.packets!.map(packet => packet.pos), positions);
    const samples = parseSubtitleDocument(bytes, "srt").tracks[0]!.samples;
    assert.deepEqual(samples.map(sample => new TextDecoder().decode(sample.data)), payloads);
    assert.deepEqual(samples.map(sample => sample.webvtt), [undefined, undefined]);
  });
}
