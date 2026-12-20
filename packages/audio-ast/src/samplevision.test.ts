import { expect, it, vi } from "vitest";
import { Reader } from "./binary.js";
import { parseAudio, probeAudio, writeAudioMetadata } from "./index.js";
import reference from "./fixtures/samplevision.json";

it.each(Object.entries(reference.files))("inspects %s without decoding or copying PCM", (name, hex) => {
  const bytes = Uint8Array.from(Buffer.from(hex, "hex")), before = bytes.slice();
  const samples = name === "smp-1-32.smp" ? 32 : 128;
  const reads = vi.spyOn(Reader.prototype, "u16");
  const ast = parseAudio(bytes);
  expect(reads).not.toHaveBeenCalled();
  reads.mockRestore();
  expect(probeAudio(bytes)).toMatchObject({ format: "smp", duration: samples / 8000,
    bitrate: bytes.length * 8 / (samples / 8000),
    streams: [{ codec: "pcm", sampleRate: 8000, channels: 1, bitsPerSample: 16,
      samples, duration: samples / 8000, bitrate: 128000 }] });
  const payload = ast.nodes.find(node => node.type === "DATA")!;
  expect(payload.size).toBe(samples * 2);
  expect(payload.data.buffer).toBe(bytes.buffer);
  expect(() => writeAudioMetadata(ast, { comment: "edited" })).toThrow("SampleVision metadata writing is unsupported");
  expect(bytes).toEqual(before);
});

it("rejects truncated headers, samples and trailers, unknown versions and invalid rates", () => {
  const bytes = Uint8Array.from(Buffer.from(reference.files["smp-1-32.smp"], "hex"));
  for (const length of [4, 21, 111, 115, 179, 394])
    expect(() => probeAudio(bytes.subarray(0, length))).toThrow();
  for (const [offset, value] of [[0, 0], [18, 51], [112, 0xffffffff], [383, 0]]) {
    const invalid = bytes.slice();
    new DataView(invalid.buffer).setUint32(offset!, value!, true);
    expect(() => probeAudio(invalid)).toThrow();
  }
});

it("trims space padding before the NUL terminator, preserving embedded comment spaces", () => {
  const bytes = Uint8Array.from(Buffer.from(reference.files["smp-1-32.smp"], "hex"));
  bytes.fill(32, 22, 112);
  bytes.set(new TextEncoder().encode("note  \0"), 22);
  bytes.set(new TextEncoder().encode("name"), 82);
  expect(probeAudio(bytes).tags).toEqual({ comment: "name: note  " });
  bytes.fill(32, 22, 112);
  expect(probeAudio(bytes).tags).toEqual({ comment: ": " });
});
