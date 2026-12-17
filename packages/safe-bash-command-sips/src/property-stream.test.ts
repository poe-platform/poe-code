import { expect, it } from "vitest";
import sharp, { readImageMetadata } from "@poe-code/image-ast";
import { writeProperties, writePropertiesStream } from "./properties.js";

for (const format of ["png", "jpeg", "webp", "tiff", "gif"] as const) {
  it(`streams standard ${format} metadata with bounded reads and writes`, async () => {
    const bytes = await sharp({ create: { width: 200, height: 100, channels: 3, background: "blue" } }).toFormat(format).toBuffer();
    const metadata = readImageMetadata(bytes), properties = new Map([["description", "x".repeat(32000)]]);
    const expected = writeProperties(bytes, format, properties, metadata);
    let position = 0;
    const source = { size: bytes.length, async read(start: number, length: number) { expect(length).toBeLessThanOrEqual(16384); return bytes.slice(start, start + length); } };
    for await (const chunk of writePropertiesStream(source, format, properties, metadata, new AbortController().signal)) {
      expect(chunk.length).toBeLessThanOrEqual(16384);
      expect(chunk).toEqual(expected.subarray(position, position + chunk.length)); position += chunk.length;
    }
    expect(position).toBe(expected.length);
  });
}

it("propagates cancellation and short reads", async () => {
  const bytes = await sharp({ create: { width: 1, height: 1, channels: 3, background: "red" } }).png().toBuffer();
  const metadata = readImageMetadata(bytes), properties = new Map([["artist", "A"]]), controller = new AbortController(), reason = new Error("cancel metadata");
  const collect = async (read: (start: number, length: number) => Promise<Uint8Array>, signal: AbortSignal) => {
    for await (const chunk of writePropertiesStream({ size: bytes.length, read }, "png", properties, metadata, signal)) expect(chunk.length).toBeLessThanOrEqual(16384);
  };
  await expect(collect(async () => new Uint8Array(), controller.signal)).rejects.toThrow("Truncated");
  await expect(collect(async (start, length) => { controller.abort(reason); return bytes.slice(start, start + length); }, controller.signal)).rejects.toBe(reason);
});
