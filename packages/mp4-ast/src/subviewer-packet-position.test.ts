import assert from "node:assert/strict";
import { it } from "node:test";
import { subviewerAst } from "./containers/adapters.js";

// FFprobe 6.1.1 and FFmpeg WASM 8.0.1 both record zero for every
// SubViewer packet, independently of cue text length and source position.
const input = "[INFORMATION]\n[TITLE]Audit\n[END INFORMATION]\n[SUBTITLE]\n" +
  "00:00:01.25,00:00:02.75\nAlpha café\n\n00:00:04.00,00:00:05.50\nBeta\n";

for (const [name, text] of [
  ["recorded UTF-8 input", input],
  ["multiline CRLF input", input.replace("Alpha café", "Alpha café[br]€2\nMore text").replaceAll("\n", "\r\n")]
] as const) {
  it(`preserves native SubViewer packet positions for ${name}`, () => {
    const bytes = new TextEncoder().encode(text);
    const plugin = subviewerAst();
    const probe = plugin.probe!(bytes, { showPackets: true });
    assert.deepEqual(probe.packets?.map(packet => packet.pos), ["0", "0"]);
    const samples = plugin.parse(bytes).tracks[0]!.samples;
    assert.deepEqual(samples.map(sample => sample.packetOffset), [0, 0]);
    assert.deepEqual(samples.map(sample => [sample.pts, sample.duration]), [[1250, 1500], [4000, 1500]]);
    assert.deepEqual(samples.map(sample => new TextDecoder().decode(sample.data)),
      [name === "recorded UTF-8 input" ? "Alpha café" : "Alpha café\n€2\nMore text", "Beta"]);
  });
}
