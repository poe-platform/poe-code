import { expect, it } from "vitest";
import { parseAudio, probeAudio, writeAudioMetadata } from "./index.js";
import reference from "./fixtures/dvms.json";

it.each(reference.files)("inspects $name without decoding CVSD samples", ({ name, hex, samples }) => {
  const bytes = Uint8Array.from(Buffer.from(hex, "hex"));
  const original = bytes.slice();
  const audio = parseAudio(bytes, { filename: name });
  expect(audio).toMatchObject({ format: "dvms", tags: {}, pictures: [], streams: [{
    codec: "cvsd", sampleRate: 8000, channels: 1, bitsPerSample: 1,
    samples, duration: samples / 8000, bitrate: 16000
  }] });
  expect(audio.nodes[1]!.data.buffer).toBe(bytes.buffer);
  expect(probeAudio(bytes, { filename: name }).streams).toEqual(audio.streams);
  expect(() => writeAudioMetadata(audio, { comment: "edited" })).toThrow("DVMS metadata writing is unsupported");
  expect(bytes).toEqual(original);
});

it("requires a filename hint for the signatureless DVMS header", () => {
  const bytes = Uint8Array.from(Buffer.from(reference.files[0]!.hex, "hex"));
  expect(() => parseAudio(bytes)).toThrow("Unsupported audio container");
  expect(() => parseAudio(bytes, { filename: "recording.bin" })).toThrow("Unsupported audio container");
  expect(parseAudio(bytes, { filename: "/recordings/RENAMED.DVMS" }).format).toBe("dvms");
});

it("rejects truncated headers, payloads, invalid checksums and unsupported bit rates", () => {
  const bytes = Uint8Array.from(Buffer.from(reference.files[0]!.hex, "hex"));
  for (const length of [0, 119, 120, bytes.length - 1])
    expect(() => parseAudio(bytes.subarray(0, length), { filename: "a.dvms" })).toThrow();
  const badChecksum = bytes.slice();
  badChecksum[0] = badChecksum[0]! ^ 1;
  expect(() => parseAudio(badChecksum, { filename: "a.dvms" })).toThrow("checksum");
  const badRate = bytes.slice();
  badRate[30] = 0;
  const view = new DataView(badRate.buffer);
  view.setUint16(118, badRate.subarray(0, 117).reduce((sum, byte) => sum + byte, 0), true);
  expect(() => parseAudio(badRate, { filename: "a.dvms" })).toThrow("rate");
});
