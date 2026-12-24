import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { parseAudio } from "./index.js";
import native from "./fixtures/native-sox-voc.json";

it.each([false, true])("inspects PCM16 VOC with a corrected block length: %s", (corrected) => {
  const bytes = Buffer.from(native.base64, "base64");
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(native.sha256);
  expect(bytes.length).toBe(299);
  // Native SoX writes 128 samples, but its declared payload only holds 124.
  expect((bytes.readUIntLE(27, 3) - 12) / 2).toBe(native.decodedSamples);
  if (corrected) bytes.writeUIntLE(12 + 128 * 2, 27, 3);
  const before = Buffer.from(bytes);
  const ast = parseAudio(bytes, { filename: "native.voc" });
  expect(ast).toMatchObject({
    format: "voc", duration: 0, bitrate: 0,
    streams: [{ codec: "pcm", bitsPerSample: 16, ...native.soxi, duration: 0, bitrate: 0 }]
  });
  expect(ast.nodes).toHaveLength(1);
  expect(ast.nodes[0]).toMatchObject({ type: "9", offset: 26, size: corrected ? 272 : 264 });
  expect(ast.nodes[0]!.data).toEqual(bytes.subarray(30, corrected ? 298 : 290));
  expect(ast.data).toBe(bytes);
  expect(bytes).toEqual(before);
});

it("rejects truncated initial VOC sound headers and payloads", () => {
  const bytes = Buffer.from(native.base64, "base64");
  for (const length of [27, 29, 30, 41, 289]) {
    expect(() => parseAudio(bytes.subarray(0, length))).toThrow("Truncated or invalid audio structure");
  }
  bytes.writeUIntLE(11, 27, 3);
  expect(() => parseAudio(bytes)).toThrow("Truncated or invalid audio structure");
});

it.each([
  [30, 4, 0, "Invalid VOC sample layout"],
  [35, 1, 0, "Invalid VOC sample layout"],
  [36, 2, 99, "Unsupported VOC encoding"]
] as const)("rejects an invalid initial VOC format field at %i", (offset, size, value, message) => {
  const bytes = Buffer.from(native.base64, "base64");
  bytes.writeUIntLE(value, offset, size);
  expect(() => parseAudio(bytes)).toThrow(message);
});
