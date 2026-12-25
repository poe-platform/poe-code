import assert from "node:assert/strict";
import { it } from "node:test";
import { assAst } from "./containers/ass.js";

const script = "[Script Info]\nScriptType: v4.00+\nPlayResX: 320\nPlayResY: 240\n[Events]\n"
  + "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
  + "Dialogue: 0,0:00:01.25,0:00:02.75,Default,,0,0,0,,Alpha café\n"
  + "Dialogue: 0,0:00:04.00,0:00:05.50,Default,,0,0,0,,Beta\n";

// Recorded FFprobe 6.1.1 packet positions; the UTF-8 case also matches WASM 8.0.1.
// These locate source dialogue lines, independently of encoded or decoded text.
for (const [name, bytes, positions, text] of [
  ["UTF-8", Buffer.from(script), ["150", "212"], "Alpha café"],
  ["CRLF multiline", Buffer.from(script.replace("Alpha café", "Alpha café\\Nnext\\nline").replaceAll("\n", "\r\n")), ["156", "231"], "Alpha café\\Nnext\\nline"],
  ["UTF-8 BOM", Buffer.from("\uFEFF" + script), ["153", "215"], "Alpha café"],
  ["UTF-16LE", Buffer.from("\uFEFF" + script, "utf16le"), ["302", "424"], "Alpha café"],
  ["UTF-16BE", Buffer.from("\uFEFF" + script, "utf16le").swap16(), ["302", "424"], "Alpha café"]
] as const) {
  it(`retains native ASS source packet positions for ${name}`, () => {
    const input = Buffer.concat([Buffer.alloc(7), bytes]).subarray(7);
    const probe = assAst().probe(input, { showPackets: true });
    assert.deepEqual(probe.packets!.map(packet => packet.pos), positions);
    assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.duration]), [[125, 150], [400, 150]]);
    assert.deepEqual(probe.packets!.map(packet => new TextDecoder().decode(
      probe.packetData!.get(`${packet.pos}:${packet.size}`))),
    [`0,0,Default,,0,0,0,,${text}`, "1,0,Default,,0,0,0,,Beta"]);
  });
}
