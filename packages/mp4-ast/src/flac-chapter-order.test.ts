import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { flacAst } from "./containers/adapters.js";

// Recorded FFprobe WASM (@ffmpeg/core 0.12.10), 1/1000 ticks.
const one = { id: 1, time_base: "1/1000", start: 1, start_time: "0.001000", end: 3, end_time: "0.003000", tags: { title: "One" } };
const two = { id: 2, time_base: "1/1000", start: 3, start_time: "0.003000", end: 4, end_time: "0.004000", tags: { title: "Two" } };
for (const [fixture, expected] of [["plain", [one, two]], ["unordered", [two, one]]] as const) {
  it(`preserves ${fixture} FLAC chapter order across resident, range and fragmented stream readers`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/flac-chapter-order/${fixture}.flac`, import.meta.url));
    const plugin = flacAst();
    assert.deepEqual(plugin.probe(bytes).chapters, expected);
    assert.deepEqual((await plugin.probeMetadata!({ size: bytes.length, async read(offset, size) {
      assert.ok(size <= 16384);
      return bytes.subarray(offset, offset + Math.min(size, 13));
    } })).chapters, expected);
    assert.deepEqual((await plugin.probeMetadataStream!((async function* () {
      for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
    })())).chapters, expected);
  });
}
