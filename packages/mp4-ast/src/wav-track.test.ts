import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { probeWavSource, wavAst } from "./index.js";

// Recorded FFmpeg n7.0.2 INFO conversion: aliases share one key, last wins.
const cases: { tags: Record<string, string>; track: string }[] = [
  { tags: { IPRT: "03/12" }, track: "03/12" },
  { tags: { ITRK: "003" }, track: "003" },
  { tags: { IPRT: "01", ITRK: "02" }, track: "02" },
  { tags: { ITRK: "01", IPRT: "02" }, track: "02" }
];

for (const { tags, track } of cases) it(`normalizes WAV track ${JSON.stringify(tags)} without reading PCM`, async () => {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array([.25, -.25])] }, { tags: { ...tags, ZZZZ: "unknown" } });
  const expected = { track, ZZZZ: "unknown" };
  assert.deepEqual(wavAst().probe(bytes).format.tags, expected);
  const result = await probeWavSource({ size: bytes.length, async read(offset, length) {
    assert.ok(length <= 16384);
    assert.ok(offset + length <= bytes.length - 4, "must not request PCM payload");
    return bytes.slice(offset, offset + Math.min(length, 3));
  }});
  assert.deepEqual(result.format.tags, expected);
});
