import assert from "node:assert/strict";
import { it } from "node:test";
import { pjsAst } from "./index.js";

// Recorded FFprobe 6.1.1 and upstream WASM 8.0.1 positions for the UTF-8 input.
const input = '12,27,"Alpha café"\n40,55,"Beta"\n';
for (const [name, text, positions, payloads] of [
  ["UTF-8", input, ["0", "20"], ["Alpha café", "Beta"]],
  ["multiline CRLF", input.replace('café"', 'café\nEncore"').replaceAll("\n", "\r\n"), ["0", "29"], ["Alpha café", "Beta"]],
  ["bare CR", input.replaceAll("\n", "\r"), ["0", "20"], ["Alpha café", "Beta"]],
  ["sorted cues", input.replace("12,27", "60,77"), ["20", "0"], ["Beta", "Alpha café"]],
  ["BOM skipped cue", "\uFEFF" + input, ["23"], ["Beta"]],
  ["duplicate cue", input + input, ["0", "20"], ["Alpha café", "Beta"]],
  ["no final newline", input.trimEnd(), ["0", "20"], ["Alpha café", "Beta"]]
] as const) {
  it(`retains PJS source packet positions for ${name}`, () => {
    const bytes = new TextEncoder().encode(text);
    const plugin = pjsAst();
    assert.deepEqual(plugin.probe(bytes, { showPackets: true }).packets!.map(packet => packet.pos), positions);
    assert.deepEqual(plugin.parse(bytes).tracks[0]!.samples.map(sample => new TextDecoder().decode(sample.data)), payloads);
  });
}
