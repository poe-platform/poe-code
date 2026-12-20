import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { flacAst } from "./index.js";

// FFmpeg 7.0.2 via @libav.js/variant-default-cli 6.0.7, with identical inputs.
const fixtures: { file: string; frames: { pts: number; pkt_pos: string; pkt_size: string; nb_samples: number }[] }[] =
  JSON.parse(readFileSync(new URL("./fixtures/flac-frame-positions/expected.json", import.meta.url), "utf8"));

for (const { file, frames } of fixtures) {
  it(`reports physical FLAC frame positions and timing for ${file}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/flac-frame-positions/${file}`, import.meta.url));
    const plugin = flacAst(), options = { showFrames: true, showPackets: true };
    for (const result of [
      plugin.probe(bytes, options),
      await plugin.probeMetadata!({ size: bytes.length, async read(offset, length) {
        assert.ok(length <= 16384);
        return bytes.subarray(offset, offset + Math.min(length, 113));
      } }, options),
      await plugin.probeMetadataStream!({ async *[Symbol.asyncIterator]() {
        const borrowed = new Uint8Array(127);
        for (let offset = 0; offset < bytes.length; offset += borrowed.length) {
          const chunk = bytes.subarray(offset, offset + borrowed.length);
          borrowed.set(chunk);
          yield borrowed.subarray(0, chunk.length);
        }
        borrowed.fill(0);
      } }, options)
    ]) {
      assert.deepEqual(Array.from(result.frames!, ({ pts, pkt_pos, pkt_size, nb_samples }) =>
        ({ pts, pkt_pos, pkt_size, nb_samples })), frames);
      assert.deepEqual(Array.from(result.packets!, ({ pos, size, pts, duration }) =>
        ({ pkt_pos: pos, pkt_size: size, pts, nb_samples: duration })), frames);
    }
  });
}
