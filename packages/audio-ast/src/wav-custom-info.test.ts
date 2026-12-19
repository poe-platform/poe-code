import { expect, it } from "vitest";
import { encodeWav, parseWav, wavInfo } from "./wav.js";
import { probeWavSource } from "./wav-source.js";
import cases from "../../../tests/fixtures/media/wav-custom-info.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 tags for mono 8 kHz PCM WAV files.
for (const { name, inputHex, tags } of cases) {
  it(`keeps the final custom WAV INFO spelling: ${name}`, async () => {
    const bytes = Buffer.from(inputHex, "hex");
    expect(parseWav(bytes).tags).toEqual(tags);
    const result = await probeWavSource({ size: bytes.length, async read(offset, length) {
      expect(length).toBeLessThanOrEqual(16384);
      expect(offset + length).toBeLessThanOrEqual(bytes.length - 200);
      return bytes.subarray(offset, offset + length);
    } });
    expect(result.tags).toEqual(tags);
  });
}

it("replaces custom INFO keys across LIST chunks with the final mixed spelling", async () => {
  const pcm = encodeWav({ sampleRate: 8000, channels: [new Float64Array(2)] });
  const bytes = Buffer.concat([pcm, wavInfo({ XABC: "First", IKEY: "Color" }), wavInfo({ xabc: "Second" }), wavInfo({ xAbC: "" })]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  const expected = { IKEY: "Color", xAbC: "" };
  expect(parseWav(bytes).tags).toEqual(expected);
  expect((await probeWavSource({ size: bytes.length, async read(offset, length) {
    return bytes.subarray(offset, offset + length);
  } })).tags).toEqual(expected);
});
