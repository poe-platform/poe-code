import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { MediaBudgetTracker, parseMp4, serializeMpegTs } from "./index.js";

const input = parseMp4(readFileSync(new URL("./fixtures/mpegts-ac3.mp4", import.meta.url)), { decodeAudio: false });

it("selects MPEG audio stream types at the MPEG-1 sample-rate boundary", () => {
  for (const [sampleRate, expected] of [[8000, 4], [22050, 4], [24000, 4], [32000, 3], [44100, 3], [48000, 3]]) {
    const tracks = input.tracks.map(track => ({ ...track, samples: [],
      codecDescriptions: track.codecDescriptions.map(desc => ({ ...desc, codecName: "mp3", sampleRate: sampleRate! })) }));
    const bytes = Buffer.from(serializeMpegTs({ ...input, tracks }));
    const pmt = bytes.subarray(2 * 188, 3 * 188);
    assert.equal(pmt.readUInt16BE(1) & 8191, 4096);
    assert.equal(pmt[17], expected);
  }
});

it("retains MPEG audio output, memory and CPU limits", () => {
  const tracks = input.tracks.map(track => ({ ...track,
    codecDescriptions: track.codecDescriptions.map(desc => ({ ...desc, codecName: "mp3", sampleRate: 44100 })) }));
  for (const limits of [{ maxOutputBytes: 188 }, { maxMemoryBytes: 188 }, { maxCpuMs: -1 }]) {
    assert.throws(() => serializeMpegTs({ ...input, tracks }, { limits }), { name: "MediaLimitExceededError" });
  }
  const budget = new MediaBudgetTracker();
  serializeMpegTs({ ...input, tracks }, { budget });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
