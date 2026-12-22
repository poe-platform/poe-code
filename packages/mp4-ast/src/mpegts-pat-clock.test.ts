import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMp4 } from "./mp4.js";
import { MediaBudgetTracker } from "./types.js";
import { serializeMpegTs } from "./containers/mpegts.js";

const input = readFileSync(new URL("./fixtures/mpegts-sdt-audio.mp4", import.meta.url));
const doc = parseMp4(input, { decodeFrames: false, decodeAudio: false });

// FFmpeg 7.0.2, copied AAC at 250000 bits/s. Inspect transport packets directly.
const cases = [
  { patPeriod: undefined, pat: [1, 17, 34, 51, 68, 86, 103] },
  { patPeriod: 0.05, pat: [1, 9, 18, 27, 36, 45, 54, 63, 72, 81, 90, 99, 108] },
  { patPeriod: 0.2, pat: [1, 34, 68, 102] },
  { patPeriod: 0.5, pat: [1, 85] }
];

for (const { patPeriod, pat } of cases) {
  it(`repeats PAT/PMT on the transport clock at ${patPeriod ?? "default"}`, () => {
    const bytes = serializeMpegTs(doc, { muxRate: 250000, ...(patPeriod === undefined ? {} : { patPeriod }) });
    const positions = new Map([[0, [] as number[]], [4096, [] as number[]]]);
    const sections = new Map<number, Uint8Array>();
    const audio = createHash("sha256");
    for (let offset = 0; offset < bytes.length; offset += 188) {
      const packet = bytes.subarray(offset, offset + 188);
      assert.equal(packet.length, 188);
      assert.equal(packet[0], 0x47);
      const pid = ((packet[1]! & 31) << 8) | packet[2]!;
      const adaptation = packet[3]! >> 4 & 3;
      if (!(adaptation & 1)) continue;
      let start = 4 + (adaptation & 2 ? 1 + packet[4]! : 0);
      const table = positions.get(pid);
      if (table) {
        assert.equal(packet[3]! & 15, table.length % 16);
        table.push(offset / 188);
        start += 1 + packet[start]!;
        const length = 3 + (((packet[start + 1]! & 15) << 8) | packet[start + 2]!);
        const section = packet.subarray(start, start + length);
        if (sections.has(pid)) assert.deepEqual(section, sections.get(pid));
        else sections.set(pid, section);
      } else if (pid === 256) {
        if (packet[1]! & 64) start += 9 + packet[start + 8]!;
        audio.update(packet.subarray(start));
      }
    }
    assert.deepEqual(positions.get(0), pat);
    assert.deepEqual(positions.get(4096), pat.map(position => position + 1));
    assert.equal(audio.digest("hex"), "62f7cae9d59c82f6a34706d5c2ade132898dbde47d8b482d4d69b57795431215");
  });
}

it("charges table repetition before allocating packets and final output", () => {
  const options = { muxRate: 250000, patPeriod: 0.05 };
  const budget = new MediaBudgetTracker();
  const bytes = serializeMpegTs(doc, { ...options, budget });
  const peak = budget.getStats().peakMemoryBytes;
  for (const limits of [
    { maxOutputBytes: bytes.length - 1 },
    { maxMemoryBytes: peak - 1 },
    { maxCpuMs: -1 }
  ]) assert.throws(() => serializeMpegTs(doc, { ...options, limits }), { name: "MediaLimitExceededError" });
  assert.deepEqual(serializeMpegTs(doc, { ...options, limits: {
    maxOutputBytes: bytes.length, maxMemoryBytes: peak
  } }), bytes);
});
