import assert from "node:assert/strict";
import { it } from "node:test";
import { aiffAst, auAst, cafAst, flacAst, mp4Ast, createSyntheticMp4 } from "./index.js";

// Untagged 8 kHz PCM containers and a stereo FLAC with a PNG cover.
const cases = [
  { ast: aiffAst, hex: "464f524d0000004041494646434f4d4d000000120001000000090010400bfa0000000000000053534e440000001a0000000000000000000100020003000400050006000700080009" },
  { ast: auAst, hex: "2e736e6400000020000000080000000300001f400000000100000000000000000064ff38012cfe70" },
  { ast: cafAst, hex: "636166660001000064657363000000000000002040bf4000000000006c70636d000000000000000200000001000000010000001064617461000000000000000c000000000064ff38012cfe70" },
  { ast: flacAst, hex: "664c6143000000220240024000000f00000f01f402f000000040348a9791dc41b89796ec3808b5b5262f860000900000000300000009696d6167652f706e6700000007436f7665722033000000080000000800000018000000000000006089504e470d0a1a0a0000000d49484452000000080000000808020000004b6d29dc00000009704859730000000100000001004f25c4d60000001249444154789c63fcc3801db0e0101fa41200d064011aabbfc2410000000049454e44ae426082fff86418003ffc0000000000002e0c" }
];

for (const { ast, hex } of cases) {
  const plugin = ast();
  it(`omits absent ${plugin.id} stream languages and tag dictionaries`, async () => {
    const bytes = Buffer.from(hex, "hex");
    const expected = plugin.id === "flac" ? [undefined, { title: "Cover 3", comment: "Cover (front)" }] : [undefined];
    const limits = { maxInputBytes: bytes.length, maxMemoryBytes: 8388608 };
    assert.deepEqual(plugin.probe(bytes, { limits }).streams.map(stream => stream.tags), expected);
    if (plugin.probeMetadata) {
      const result = await plugin.probeMetadata({ size: bytes.length, async read(offset, length) {
        assert.ok(length <= 16384);
        return bytes.subarray(offset, offset + length);
      } }, { limits });
      assert.deepEqual(result.streams.map(stream => stream.tags), expected);
    }
    if (plugin.probeMetadataStream) {
      const result = await plugin.probeMetadataStream((async function* () {
        for (let at = 0; at < bytes.length; at += 13) yield bytes.subarray(at, at + 13);
      })(), { limits });
      assert.deepEqual(result.streams.map(stream => stream.tags), expected);
    }
  });
}

it("preserves MP4 source languages, including und", () => {
  for (const language of ["pol", "und"]) {
    const doc = mp4Ast().parse(createSyntheticMp4({ frameCount: 1, includeAudio: true }));
    const bytes = mp4Ast().serialize({ ...doc, tracks: doc.tracks.map(track => ({ ...track, language })) });
    assert.equal(mp4Ast().probe(bytes).streams[0]!.tags?.language, language);
  }
});
