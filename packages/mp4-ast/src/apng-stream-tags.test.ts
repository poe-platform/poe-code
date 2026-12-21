import assert from "node:assert/strict";
import { it } from "node:test";
import { apngAst } from "./containers/apng.js";
import { buildProbeResultFromDoc } from "./mp4.js";
import fixtures from "./fixtures/apng-stream-tags.json" with { type: "json" };

// FFprobe 7.0.2 omits stream tags for plain and tEXt-bearing APNG inputs.
for (const { name, inputHex, frames } of fixtures) {
  it(`does not invent an APNG language for ${name}`, () => {
    const bytes = Buffer.from(inputHex, "hex");
    const result = apngAst().probe(bytes, { showPackets: true });
    assert.deepEqual(result.streams[0]!.tags, {});
    assert.equal(result.packets!.length, frames);
  });
}

it("preserves actual APNG track metadata without changing MP4 language defaults", () => {
  const bytes = Buffer.from(fixtures[0]!.inputHex, "hex");
  const doc = apngAst().parse(bytes);
  const track = { ...doc.tracks[0]!, metadata: { title: "Summer", language: "eng" } };
  const result = buildProbeResultFromDoc({ ...doc, tracks: [track] }, bytes.length, "clip.png");
  assert.deepEqual(result.streams[0]!.tags, { title: "Summer", language: "eng" });
  const mp4 = buildProbeResultFromDoc({ ...doc, containerFormat: "mp4" }, bytes.length, "clip.mp4");
  assert.equal(mp4.streams[0]!.tags?.language, "und");
});
