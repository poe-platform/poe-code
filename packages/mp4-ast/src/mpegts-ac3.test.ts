import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { MediaBudgetTracker, parseMp4, serializeMpegTs } from "./index.js";

const input = parseMp4(readFileSync(new URL("./fixtures/mpegts-ac3.mp4", import.meta.url)), { decodeAudio: false });

for (const mpegtsLatm of [false, true]) {
  it(`copies AC-3 syncframes with native MPEG-TS signaling (latm=${mpegtsLatm})`, () => {
    const bytes = Buffer.from(serializeMpegTs(input, { mpegtsLatm }));
    const groups: Buffer[][] = [];
    const lengths: number[] = [];
    for (let offset = 0; offset < bytes.length; offset += 188) {
      const packet = bytes.subarray(offset, offset + 188);
      assert.equal(packet[0], 0x47);
      const pid = packet.readUInt16BE(1) & 8191;
      const adaptation = packet[3]! >> 4 & 3;
      if (!(adaptation & 1)) continue;
      let start = 4 + (adaptation & 2 ? 1 + packet[4]! : 0);
      if (pid === 4096) {
        start += 1 + packet[start]!;
        const entry = start + 12;
        // FFmpeg 7.0.2: AC-3 stream type and registration, followed by language.
        assert.equal(packet[entry], 0x81);
        assert.deepEqual([...packet.subarray(entry + 5, entry + 11)], [5, 4, 65, 67, 45, 51]);
      }
      if (pid !== 256) continue;
      if (packet[1]! & 64) {
        assert.equal(packet.readUIntBE(start, 4), 0x1bd);
        lengths.push(packet.readUInt16BE(start + 4));
        start += 9 + packet[start + 8]!;
        groups.push([]);
      }
      groups.at(-1)!.push(packet.subarray(start));
    }
    // Native groups seven 384-byte syncframes, then three; PES lengths include 8 header bytes.
    assert.deepEqual(lengths, [2696, 1160]);
    assert.deepEqual(groups.map(parts => Buffer.concat(parts).length), [2688, 1152]);
    const payload = Buffer.concat(groups.flat());
    const samples = input.tracks[0]!.samples;
    assert.equal(samples.length, 10);
    let offset = 0;
    for (const sample of samples) {
      assert.equal(payload.readUInt16BE(offset), 0x0b77);
      assert.deepEqual(payload.subarray(offset, offset + sample.size), Buffer.from(sample.data));
      offset += sample.size;
    }
    assert.equal(payload.length, offset);
  });
}

it("does not fabricate AAC for an empty AC-3 track", () => {
  const bytes = serializeMpegTs({ ...input, tracks: input.tracks.map(track => ({ ...track, samples: [] })) });
  assert.equal(bytes.length, 3 * 188);
});

it("bounds copied AC-3 output and memory and checks CPU while grouping frames", () => {
  for (const limits of [{ maxOutputBytes: 1000 }, { maxMemoryBytes: 1000 }, { maxCpuMs: -1 }]) {
    assert.throws(() => serializeMpegTs(input, { limits }), { name: "MediaLimitExceededError" });
  }
  const budget = new MediaBudgetTracker();
  serializeMpegTs(input, { budget });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
