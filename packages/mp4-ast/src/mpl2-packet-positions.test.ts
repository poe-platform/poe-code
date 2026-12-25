import assert from "node:assert/strict";
import { it } from "node:test";
import { mpl2Ast } from "./containers/mpl2.js";

// FFprobe 6.1.1 and original C/C++ WASM 8.0.1 both report ["0", "20"].
it("retains recorded native MPL2 packet positions with UTF-8 dialogue", () => {
  const bytes = new TextEncoder().encode("[12][27]Alpha café\n[40][55]Beta\n");
  const probe = mpl2Ast().probe(bytes, { showPackets: true });
  assert.deepEqual(probe.packets!.map(packet => packet.pos), ["0", "20"]);
  assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.duration]), [[12, 15], [40, 15]]);
  assert.equal(probe.streams[0]!.codec_name, "mpl2");
});

for (const [ending, positions] of [["\n", [0, 25]], ["\r\n", [0, 26]], ["\r", [0, 25]]] as const) {
  it(`retains MPL2 source positions for multiline dialogue and ${JSON.stringify(ending)} endings`, () => {
    const text = `[12][27]Alpha café|next${ending}[40][55]Beta`;
    const bytes = new TextEncoder().encode(`prefix${text}`).subarray(6);
    const plugin = mpl2Ast();
    const samples = plugin.parse(bytes).tracks[0]!.samples;
    assert.deepEqual(samples.map(sample => sample.offset), positions);
    assert.deepEqual(samples.map(sample => new TextDecoder().decode(sample.data)), ["Alpha café|next", "Beta"]);
    assert.deepEqual(plugin.probe(bytes, { showPackets: true }).packets!.map(packet => packet.pos), positions.map(String));
  });
}

it("retains MPL2 source positions through sorting, skipped lines, and duplicate removal", () => {
  const bytes = new TextEncoder().encode("[40][55]Beta\r\n\r\nignored\r\n[12][]Alpha café\r\n[40][55]Beta");
  const samples = mpl2Ast().parse(bytes).tracks[0]!.samples;
  assert.deepEqual(samples.map(sample => [sample.offset, sample.pts, sample.duration]), [[25, 12, 28], [0, 40, 15]]);
});
