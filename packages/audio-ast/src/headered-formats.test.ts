import { expect, it } from "vitest";
import { ascii, join, uint32 } from "./binary.js";
import { decodePcm, probeAudio, probeWavSource } from "./index.js";
import { riffChunk } from "./wav.js";

// RIFF WAVEFORMATEX and Creative Voice File headers; expected layouts follow
// SoX 14.4.2 wav.c/ima_rw.c/adpcm.c and voc.c startread (unknown VOC length).
function wav(format: number, channels = 1, partial = 0): Uint8Array {
  const adpcm = format === 2 || format === 17;
  const align = (format === 2 ? 8 : format === 17 ? 8 : 1) * channels;
  const samplesPerBlock = format === 2 ? 4 : 9;
  const fmt = new Uint8Array(format === 2 ? 50 : adpcm ? 20 : 18);
  const v = new DataView(fmt.buffer);
  v.setUint16(0, format, true); v.setUint16(2, channels, true);
  v.setUint32(4, 8000, true); v.setUint32(8, adpcm ? Math.floor(8000 * align / samplesPerBlock) : 8000 * align, true);
  v.setUint16(12, align, true); v.setUint16(14, adpcm ? 4 : 8, true);
  v.setUint16(16, fmt.length - 18, true);
  if (adpcm) v.setUint16(18, samplesPerBlock, true);
  if (format === 2) {
    v.setUint16(20, 7, true);
    [256, 0, 512, -256, 0, 0, 192, 64, 240, 0, 460, -208, 392, -232]
      .forEach((coefficient, i) => v.setInt16(22 + i * 2, coefficient, true));
  }
  const body = join([ascii("WAVE"), riffChunk("fmt ", fmt),
    riffChunk("fact", uint32(1, true)), riffChunk("data", new Uint8Array(align * 2 + partial))]);
  return join([ascii("RIFF"), uint32(body.length, true), body]);
}

it.each([
  [1, "pcm", 8, 2], [6, "pcm_alaw", 8, 2], [7, "pcm_mulaw", 8, 2],
  [2, "adpcm_ms", 4, 8], [17, "adpcm_ima_wav", 4, 18]
] as const)("inspects WAV format %i through resident and retained probes", async (format, codec, bitsPerSample, samples) => {
  for (const channels of [1, 2]) {
    const bytes = wav(format, channels), before = bytes.slice();
    const resident = probeAudio(bytes);
    expect(resident).toMatchObject({ format: "wav", streams: [{ codec, sampleRate: 8000, channels, bitsPerSample, samples, duration: samples / 8000 }] });
    expect(await probeWavSource({ size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length) })).toEqual(resident);
    expect(bytes).toEqual(before);
    if (format !== 1) expect(() => decodePcm(bytes)).toThrow(/PCM/);
  }
});
it.each([[2, 7, 10], [17, 4, 19]] as const)("counts a short final ADPCM block for format %i", (format, partial, samples) => {
  expect(probeAudio(wav(format, 1, partial)).streams[0]?.samples).toBe(samples);
});
it.each([2, 17])("rejects malformed ADPCM format %i without allocating decoded samples", async (format) => {
  for (const [offset, value] of [[36, 65535], [38, 65535], [32, 0], [34, 8]]) {
    const bytes = wav(format);
    new DataView(bytes.buffer).setUint16(offset!, value!, true);
    expect(() => probeAudio(bytes)).toThrow();
    await expect(probeWavSource({ size: bytes.length, read: async (start, length) => bytes.slice(start, start + length) })).rejects.toThrow();
  }
});

function block(type: number, data: Uint8Array): Uint8Array {
  return join([new Uint8Array([type, data.length & 255, data.length >> 8 & 255, data.length >> 16]), data]);
}
function voc(...blocks: Uint8Array[]): Uint8Array {
  return join([ascii("Creative Voice File\x1a"), new Uint8Array([26, 0, 20, 1, 31, 17]), ...blocks, new Uint8Array(1)]);
}
it.each([
  [0, 8, "pcm_u8"], [1, 4, "adpcm_sbpro_4"], [2, 3, "adpcm_sbpro_3"], [3, 2, "adpcm_sbpro_2"],
  [4, 16, "pcm"], [6, 8, "pcm_alaw"], [7, 8, "pcm_mulaw"], [512, 4, "adpcm_ct"]
] as const)("inspects VOC codec %i without expanding samples or repeat loops", (encoding, bits, codec) => {
  const header = new Uint8Array(12), v = new DataView(header.buffer);
  v.setUint32(0, 8000, true); header[4] = bits; header[5] = 1; v.setUint16(6, encoding, true);
  const bytes = voc(block(6, new Uint8Array([255, 255])), block(9, join([header, new Uint8Array(8)])), block(7, new Uint8Array()));
  expect(probeAudio(bytes)).toMatchObject({ format: "voc", duration: 0, streams: [{ codec, sampleRate: 8000, channels: 1, bitsPerSample: bits, samples: 0 }] });
});
it("inspects legacy and extended VOC headers and bounds block payloads", () => {
  const sound = block(1, new Uint8Array([131, 0, 128, 128]));
  expect(probeAudio(voc(sound)).streams[0]).toMatchObject({ codec: "pcm_u8", sampleRate: 8000, channels: 1 });
  const extended = voc(block(8, new Uint8Array([128, 193, 0, 1])), sound);
  expect(probeAudio(extended).streams[0]).toMatchObject({ sampleRate: 8000, channels: 2 });
  expect(() => probeAudio(extended.subarray(0, extended.length - 2))).toThrow();
  expect(() => probeAudio(voc(block(9, new Uint8Array(11))))).toThrow();
  expect(() => probeAudio(voc(block(1, new Uint8Array([131, 99, 0]))))).toThrow(/encoding/);
  expect(() => probeAudio(voc(block(8, new Uint8Array(4))))).toThrow();
});
