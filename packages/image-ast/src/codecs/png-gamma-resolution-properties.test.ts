import { expect, it } from "vitest";
import { makeChunk } from "./png-chunks.js";
import { encodePngImage, readPngMetadata } from "./png.js";
import { readPngMetadataFromSource } from "./png-storage.js";

it.each([
  [16, "0.00016"], [45455, "0.45455"],
  [100000, "1"], [123456789, "1234.5679"], [625000000, "6250"]
] as const)("formats PNG source gamma %i with native precision", async (value, expected) => {
  const png = encodePngImage({ width: 1, height: 1, data: Uint8Array.of(17, 34, 51, 255) });
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, value);
  const bytes = Buffer.concat([png.subarray(0, 33), makeChunk("gAMA", payload), png.subarray(33)]);
  const streamed = await readPngMetadataFromSource({ size: bytes.length,
    async read(position, length) { return bytes.subarray(position, position + length); }
  }, new AbortController().signal);
  for (const metadata of [readPngMetadata(bytes), streamed]) {
    expect(metadata.gamma).toBe(value / 100000);
    expect(metadata.properties?.["png:gAMA"]).toBe(`gamma=${expected} (See Gamma, above)`);
  }
});

for (const type of ["gAMA", "pHYs"]) {
  it.each(["absent", "short", "long", "crc", "late", ...(type === "gAMA" ? ["zero", "small", "large"] : [])])(`omits ${type} properties for %s chunks`, async variant => {
    const png = encodePngImage({ width: 1, height: 1, data: Uint8Array.of(17, 34, 51, 255) });
    const valid = type === "gAMA" ? Uint8Array.of(0, 0, 177, 143) : Uint8Array.of(0, 0, 11, 18, 0, 0, 11, 18, 1);
    const payload = variant === "short" ? valid.subarray(1) : variant === "long" ? Uint8Array.of(...valid, 0)
      : variant === "zero" ? new Uint8Array(valid.length) : valid;
    if (variant === "small" || variant === "large") new DataView(payload.buffer).setUint32(0, variant === "small" ? 15 : 625000001);
    const chunk = variant === "absent" ? new Uint8Array() : makeChunk(type, payload);
    if (variant === "crc") chunk[chunk.length - 1] = chunk[chunk.length - 1]! ^ 1;
    const offset = variant === "late" ? png.length - 12 : 33;
    const bytes = Buffer.concat([png.subarray(0, offset), chunk, png.subarray(offset)]);
    const streamed = await readPngMetadataFromSource({ size: bytes.length,
      async read(position, length) { return bytes.subarray(position, position + length); }
    }, new AbortController().signal);
    for (const metadata of [readPngMetadata(bytes), streamed]) {
      expect(metadata.properties?.[`png:${type}`]).toBeUndefined();
    }
  });
}

it.each([[0, 2834, 1], [2834, 0, 0], [0, 0, 1], [2834, 5668, 2]] as const)("exposes raw pHYs values %i, %i, %i", async (x, y, unit) => {
  const png = encodePngImage({ width: 1, height: 1, data: Uint8Array.of(17, 34, 51, 255) });
  const payload = new Uint8Array(9);
  const view = new DataView(payload.buffer);
  view.setUint32(0, x);
  view.setUint32(4, y);
  payload[8] = unit;
  const bytes = Buffer.concat([png.subarray(0, 33), makeChunk("pHYs", payload), png.subarray(33)]);
  const streamed = await readPngMetadataFromSource({ size: bytes.length,
    async read(position, length) { return bytes.subarray(position, position + length); }
  }, new AbortController().signal);
  for (const metadata of [readPngMetadata(bytes), streamed]) {
    expect(metadata.properties?.["png:pHYs"]).toBe(`x_res=${x}, y_res=${y}, units=${unit}`);
    expect(metadata.resolution).toEqual(x === 0 || y === 0 ? undefined : { x, y, unit: "unknown" });
  }
});
