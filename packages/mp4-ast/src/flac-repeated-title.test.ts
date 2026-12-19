import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { flacAst } from "./index.js";

// Recorded FFprobe 7.0.2 / @ffmpeg/core 0.12.10 results.
for (const name of ["repeated-name", "plain"]) {
  const bytes = readFileSync(new URL(`./fixtures/flac-chapter-titles/${name}.flac`, import.meta.url));
  const expected = name === "repeated-name" ? [
    { id: 1, time_base: "1/1000", start: 1, start_time: "0.001000", end: 4, end_time: "0.004000", tags: { title: "New" } }
  ] : [
    { id: 1, time_base: "1/1000", start: 1, start_time: "0.001000", end: 3, end_time: "0.003000", tags: { title: "One" } },
    { id: 2, time_base: "1/1000", start: 3, start_time: "0.003000", end: 4, end_time: "0.004000", tags: { title: "Two" } }
  ];
  for (const route of ["resident", "range", "stream"]) it(`preserves the latest FLAC chapter title: ${name}, ${route}`, async () => {
    const plugin = flacAst();
    const result = route === "resident" ? plugin.probe(bytes)
      : route === "range" ? await plugin.probeMetadata!({ size: bytes.length, async read(offset, length) {
        assert.ok(length <= 16384);
        return bytes.subarray(offset, offset + length);
      } }) : await plugin.probeMetadataStream!((async function* () {
        for (let at = 0; at < bytes.length; at += 13) yield bytes.subarray(at, at + 13);
      })());
    assert.deepEqual(result.chapters, expected);
  });
}
