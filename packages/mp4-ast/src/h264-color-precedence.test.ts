import assert from "node:assert/strict";
import { it } from "node:test";
import { probeMp4, probeMp4Source } from "./index.js";
import fixtures from "./fixtures/h264-color-precedence.json" with { type: "json" };

// Independently encoded SDR/HDR inputs, stream-copied with matching or conflicting
// container tags. Expected stream fields were recorded with FFprobe 7.0.2.
for (const reader of ["resident", "source"]) {
  for (const { name, inputBase64, expected } of fixtures) {
    it(`${reader} preserves SPS color descriptors for ${name}`, async () => {
      const bytes = Buffer.from(inputBase64, "base64");
      const probe = reader === "resident" ? probeMp4(bytes) : await probeMp4Source({
        size: bytes.length,
        async read(offset, length) { return bytes.subarray(offset, offset + Math.min(length, 31)); }
      }, { syncSamples() {
        const keys = new Set<number>();
        return { add(n: number) { keys.add(n); }, has(n: number) { return keys.has(n); } };
      } });
      const streams = [];
      for await (const stream of probe.streams) {
        streams.push(Object.fromEntries(Object.entries(stream).filter(([key]) => key in expected)));
      }
      assert.deepEqual(streams, [expected]);
    });
  }
}
