import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createSyntheticMp4, parseMp4 } from "./mp4.js";
import { serializeMpegTs } from "./containers/mpegts.js";
import { MediaBudgetTracker } from "./types.js";
import cases from "./fixtures/mpegts-pcr-clock.json" with { type: "json" };

const doc = parseMp4(readFileSync(new URL("./fixtures/mpegts-sdt-audio.mp4", import.meta.url)), {
  decodeFrames: false, decodeAudio: false
});

// Recorded FFmpeg 7.0.2 copied AAC: packet position, 27 MHz PCR, adaptation control.
for (const expected of cases) {
  it(`matches transport-clock PCR at ${expected.muxRate} bits/s and ${expected.pcrPeriod} ms`, () => {
    const bytes = serializeMpegTs(doc, expected);
    const clocks: number[][] = [], starts: number[][] = [], pat: number[] = [];
    const payload = createHash("sha256");
    const continuity = new Map<number, number>();
    let advertisedPid: number | undefined;
    for (let offset = 0; offset < bytes.length; offset += 188) {
      const p = bytes.subarray(offset, offset + 188);
      assert.equal(p.length, 188);
      assert.equal(p[0], 0x47);
      const pid = ((p[1]! & 31) << 8) | p[2]!;
      const adaptation = p[3]! >> 4 & 3;
      if (pid === 8191) continue;
      const cc = p[3]! & 15;
      if (continuity.has(pid)) assert.equal(cc, (continuity.get(pid)! + (adaptation & 1)) & 15);
      continuity.set(pid, cc);
      if (pid === 0) pat.push(offset / 188);
      if ((adaptation & 2) && p[4]! >= 7 && (p[5]! & 16)) {
        assert.equal(pid, advertisedPid);
        const base = p[6]! * 2 ** 25 + p[7]! * 2 ** 17 + p[8]! * 512 + p[9]! * 2 + (p[10]! >> 7);
        clocks.push([offset / 188, base * 300 + ((p[10]! & 1) << 8) + p[11]!, adaptation]);
      }
      if (!(adaptation & 1)) continue;
      let pos = 4 + ((adaptation & 2) ? 1 + p[4]! : 0);
      if (pid === 4096) {
        pos += 1 + p[pos]!;
        advertisedPid = ((p[pos + 8]! & 31) << 8) | p[pos + 9]!;
      }
      if (pid !== advertisedPid) continue;
      if (p[1]! & 64) {
        assert.deepEqual([...p.subarray(pos, pos + 3)], [0, 0, 1]);
        const time = pos + 9;
        const pts = (p[time]! & 14) * 536870912 + p[time + 1]! * 4194304 +
          (p[time + 2]! & 254) * 16384 + p[time + 3]! * 128 + (p[time + 4]! >> 1);
        starts.push([offset / 188, pid, pts, (p[pos + 4]! << 8) | p[pos + 5]!]);
        pos += 9 + p[pos + 8]!;
      }
      payload.update(p.subarray(pos));
    }
    assert.deepEqual(clocks, expected.clocks);
    assert.deepEqual(pat, expected.pat);
    assert.deepEqual(starts, expected.starts);
    assert.equal(bytes.length / 188, expected.packets);
    assert.equal(payload.digest("hex"), expected.payload);
  });
}

it("charges PCR packets and final output before allocation", () => {
  const options = { muxRate: 750000, pcrPeriod: 50 };
  const budget = new MediaBudgetTracker();
  const bytes = serializeMpegTs(doc, { ...options, budget });
  const peak = budget.getStats().peakMemoryBytes;
  for (const limits of [
    { maxOutputBytes: bytes.length - 1 }, { maxMemoryBytes: peak - 1 }, { maxCpuMs: -1 }
  ]) assert.throws(() => serializeMpegTs(doc, { ...options, limits }), { name: "MediaLimitExceededError" });
  assert.deepEqual(serializeMpegTs(doc, { ...options, limits: {
    maxOutputBytes: bytes.length, maxMemoryBytes: peak
  } }), bytes);
});

it("forces program tables once per video PES while padding", () => {
  const video = parseMp4(createSyntheticMp4({ width: 16, height: 16, fps: 25, frameCount: 3 }));
  const bytes = serializeMpegTs(video, { muxRate: 500000, patPmtAtFrames: true, patPeriod: 100, sdtPeriod: 100 });
  let tables = 0;
  for (let offset = 0; offset < bytes.length; offset += 188) {
    if ((((bytes[offset + 1]! & 31) << 8) | bytes[offset + 2]!) === 0) tables++;
  }
  assert.equal(tables, 3);
});
