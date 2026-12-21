import assert from "node:assert/strict";
import { it } from "node:test";
import { gifAst } from "./containers/adapters.js";
import { buildProbeResultFromDoc } from "./mp4.js";
import fixtures from "./fixtures/gif-packet-data.json" with { type: "json" };

it("omits undeclared GIF stream language without changing frames or timing", () => {
  const bytes = Buffer.from(fixtures[0]!.parts.join(""), "hex");
  const probe = gifAst().probe(bytes, { showPackets: true });
  assert.deepEqual(probe.streams[0]!.tags, {});
  assert.equal(probe.streams[0]!.nb_frames, "2");
  assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.duration]), [[0, 4], [4, 4]]);
});

it("keeps GIF format comments separate and preserves explicit stream metadata", () => {
  const bytes = Buffer.from(fixtures[0]!.parts.join(""), "hex");
  const doc = gifAst().parse(bytes, { decodeFrames: false });
  const commented = { ...doc, metadata: { comment: "Summer" } };
  const probe = buildProbeResultFromDoc(commented, bytes.length, "clip.gif");
  assert.deepEqual(probe.streams[0]!.tags, {});
  assert.equal(probe.format.tags?.comment, "Summer");
  const tagged = buildProbeResultFromDoc({ ...commented,
    tracks: [{ ...doc.tracks[0]!, metadata: { language: "eng", title: "Animation" } }]
  }, bytes.length, "clip.gif");
  assert.deepEqual(tagged.streams[0]!.tags, { language: "eng", title: "Animation" });
});
