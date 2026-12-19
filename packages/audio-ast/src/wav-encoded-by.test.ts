import { expect, it } from "vitest";
import { parseWav } from "./wav.js";
import { probeWavSource, type WavTagSpan } from "./wav-source.js";

// Recorded FFprobe format.tags: { encoded_by: "Session A", ZZZZ: "unknown" }.
const bytes = Buffer.from("524946465600000057415645666d74201000000001000100401f0000803e0000020010004c49535426000000494e464f495443480a00000053657373696f6e2041005a5a5a5a08000000756e6b6e6f776e006461746104000000002000e0", "hex");

it("normalizes WAV ITCH in resident metadata", () => {
  expect(parseWav(bytes).tags).toEqual({ encoded_by: "Session A", ZZZZ: "unknown" });
});

it("normalizes materialized tags and spans without reading a 512 MiB PCM payload", async () => {
  const header = Buffer.from(bytes.subarray(0, bytes.length - 4));
  const pcmSize = 512 * 1024 * 1024;
  header.writeUInt32LE(header.length + pcmSize - 8, 4);
  header.writeUInt32LE(pcmSize, header.length - 4);
  const source = { size: header.length + pcmSize, async read(offset: number, length: number) {
    expect(length).toBeLessThanOrEqual(16384);
    expect(offset + length).toBeLessThanOrEqual(header.length);
    return header.subarray(offset, offset + length);
  } };
  expect((await probeWavSource(source)).tags).toEqual({ encoded_by: "Session A", ZZZZ: "unknown" });
  const spans: WavTagSpan[] = [];
  await probeWavSource(source, { onTag: async span => { spans.push(span); } });
  expect(spans).toEqual([
    { key: "encoded_by", offset: 56, length: 10 },
    { key: "ZZZZ", offset: 74, length: 8 }
  ]);
});
