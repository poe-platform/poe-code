import assert from "node:assert/strict";
import { it } from "node:test";
import { createSyntheticMp4, MediaBudgetTracker, parseMp4, serializeMpegTs } from "./index.js";

const source = parseMp4(createSyntheticMp4({ frameCount: 1, includeAudio: true }));
const audio = source.tracks.find(track => track.type === "audio")!;

function ac3Document(mode: number, service: number, surround = 0, bsid = 8) {
  const data = new Uint8Array([0x0b, 0x77, 0, 0, 12, bsid << 3 | service, mode << 5 | surround << 3]);
  return { ...source, tracks: [{ ...audio, language: "und", codecDescriptions: [{
    ...audio.codecDescriptions[0]!, codecName: "ac3", formatFourCC: "ac-3"
  }], samples: [{ ...audio.samples[0]!, data, size: data.length }] }] };
}

// DVB A038 component_type: service completeness, bsmod, and channel configuration.
for (const [mode, service, surround, bsid, component] of [
  [1, 0, 0, 8, 0x40], [0, 0, 0, 8, 0x41], [2, 0, 0, 8, 0x42],
  [2, 0, 2, 8, 0x43], [7, 0, 0, 8, 0x44], [1, 1, 0, 8, 0x08],
  [2, 4, 0, 8, 0x22], [1, 7, 0, 8, 0x38], [2, 7, 0, 9, 0x7a]
]) {
  it(`signals DVB AC-3 mode ${mode}, service ${service}, surround ${surround}, bsid ${bsid}`, () => {
    const doc = ac3Document(mode!, service!, surround, bsid);
    const baseline = serializeMpegTs(doc);
    const bytes = serializeMpegTs(doc, { mpegtsSystemB: true });
    for (let offset = 0; offset < bytes.length; offset += 188) {
      const packet = bytes.subarray(offset, offset + 188);
      const pid = ((packet[1]! & 31) << 8) | packet[2]!;
      if (pid !== 4096) {
        assert.deepEqual(packet, baseline.subarray(offset, offset + 188));
        continue;
      }
      const section = packet.subarray(5, 5 + 3 + (((packet[6]! & 15) << 8) | packet[7]!));
      assert.equal(section[12], 6);
      assert.equal(section[16], 17);
      assert.deepEqual([...section.subarray(17, 34)], [5, 4, 65, 67, 45, 51, 0x6a, 3, 0xc0, component, bsid, 10, 4, 117, 110, 100, 0]);
      let crc = 0xffffffff;
      for (const byte of section) {
        crc ^= byte << 24;
        for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc & 0x80000000 ? 0x04c11db7 : 0);
      }
      assert.equal(crc, 0);
    }
  });
}

it("leaves AAC transport bytes unchanged with system_b", () => {
  assert.deepEqual(serializeMpegTs(source, { mpegtsSystemB: true }), serializeMpegTs(source));
});

it("omits optional DVB fields when no valid AC-3 header is available", () => {
  const doc = ac3Document(1, 0);
  for (const samples of [[], [{ ...doc.tracks[0]!.samples[0]!, data: new Uint8Array([0]) }]]) {
    const bytes = serializeMpegTs({ ...doc, tracks: [{ ...doc.tracks[0]!, samples }] }, { mpegtsSystemB: true });
    assert.deepEqual([...bytes.subarray(188 * 2 + 28, 188 * 2 + 31)], [0x6a, 1, 0]);
  }
});

it("meters DVB descriptor memory, CPU, and output", () => {
  const doc = ac3Document(1, 0);
  for (const limits of [{ maxOutputBytes: 564 }, { maxMemoryBytes: 564 }, { maxCpuMs: -1 }]) {
    assert.throws(() => serializeMpegTs(doc, { mpegtsSystemB: true, limits }), { name: "MediaLimitExceededError" });
  }
  const budget = new MediaBudgetTracker();
  serializeMpegTs(doc, { mpegtsSystemB: true, budget });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
