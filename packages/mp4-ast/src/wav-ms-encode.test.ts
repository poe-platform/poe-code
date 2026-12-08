import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeMsWav } from "./containers/wav-ms.js";
import { MediaBudgetTracker } from "./types.js";

it("bounds MS ADPCM output allocations and rejects incompatible channel data", () => {
  const samples = [new Float32Array(160)];
  assert.throws(() => encodeMsWav(samples, 1024, new MediaBudgetTracker({ maxMemoryBytes: 1023 })), /memory/i);
  assert.throws(() => encodeMsWav(samples, 1024, new MediaBudgetTracker({ maxOutputBytes: 1023 })), /output/i);
  assert.throws(() => encodeMsWav(Array.from({ length: 3 }, () => new Float32Array(1)), 1024), /mono or stereo/);
  assert.throws(() => encodeMsWav([new Float32Array(1), new Float32Array(2)], 1024), /Unequal/);
  assert.deepEqual(encodeMsWav([new Float32Array(0)], 1024), new Uint8Array(0));
});

it("writes the requested Microsoft ADPCM encoder rate in the WAV format header", async () => {
  const { readFileSync } = await import("node:fs");
  const { parseWav, serializeWav } = await import("./containers/adapters.js");
  const input = readFileSync(new URL("../../safe-bash-command-ffmpeg/src/fixtures/wav-ms-1.wav", import.meta.url));
  const document = parseWav(input);
  for (const bitrate of [undefined, 32_000, 64_000]) {
    const output = Buffer.from(serializeWav(document, { audioCodec: "adpcm_ms", audioBitrate: bitrate }));
    const format = output.indexOf("fmt ") + 8;
    assert.equal(output.readUInt32LE(format + 8), (bitrate ?? 128_000) / 8);
  }
});
