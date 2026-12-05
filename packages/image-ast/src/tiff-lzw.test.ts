import { expect, it, vi } from "vitest";
import { RustLzwEncoder } from "safe-bash-byte-codec-engine";
import { decodeTiffImage } from "./codecs/netpbm.js";

function fixture(payload: Uint8Array, pixels: number): Uint8Array {
  const tags = [[256, 4, pixels], [257, 4, 1], [258, 3, 8], [259, 3, 5], [262, 3, 1],
    [273, 4, 8 + 2 + 9 * 12 + 4], [277, 3, 1], [278, 4, 1], [279, 4, payload.length]];
  const offset = 8 + 2 + tags.length * 12 + 4;
  const bytes = Buffer.alloc(offset + payload.length + 19, 99).subarray(11, 11 + offset + payload.length);
  bytes.fill(0);
  bytes.set([73, 73, 42, 0, 8, 0, 0, 0]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint16(8, tags.length, true);
  for (const [index, [tag, type, value]] of tags.entries()) {
    const at = 10 + index * 12;
    view.setUint16(at, tag!, true); view.setUint16(at + 2, type!, true);
    view.setUint32(at + 4, 1, true); view.setUint32(at + 8, value!, true);
  }
  bytes.set(payload, offset);
  return bytes;
}

function codes(values: readonly number[], widths: readonly number[] = []): Uint8Array {
  const bits = values.map((value, index) => value.toString(2).padStart(widths[index] ?? 9, "0")).join("");
  return Uint8Array.from({ length: Math.ceil(bits.length / 8) }, (_, index) =>
    Number.parseInt(bits.slice(index * 8, index * 8 + 8).padEnd(8, "0"), 2));
}

// Captured from the buffered decoder before removing its TypeScript dictionary.
it.each([
  { codes: [256, 65], pixels: 1, expected: [65] },
  { codes: [65, 66, 257], pixels: 2, expected: [65, 66] },
  { codes: [256, 256, 65, 257], pixels: 1, expected: [65] },
  { codes: [256, 65, 258, 256, 66], pixels: 4, expected: [65, 65, 65, 66] },
  { codes: [256, 65, 258, 259, 257], pixels: 6, expected: [65, 65, 65, 65, 65, 65] },
  { codes: [256, 65, 258, 259, 257], pixels: 2, expected: [65, 65] },
  { codes: [256, 65, 259], pixels: 1, expected: [65] },
  { codes: [256, 65, 259], pixels: 2, error: "Invalid TIFF LZW dictionary code" },
  { codes: [256, 258], pixels: 1, error: "Invalid TIFF LZW dictionary code" },
  { codes: [256, 65, 257], pixels: 2, error: "Truncated TIFF LZW pixels" },
  { codes: [256], pixels: 1, error: "Truncated TIFF LZW pixels" },
  { codes: [], pixels: 1, error: "Truncated TIFF LZW pixels" }
])("preserves clipped TIFF LZW pixels and errors ($codes, $pixels pixels)", item => {
  const bytes = fixture(codes(item.codes), item.pixels), original = Buffer.from(bytes);
  if (item.error) expect(() => decodeTiffImage(bytes)).toThrow(item.error);
  else expect(decodeTiffImage(bytes).data).toEqual(Uint8Array.from(item.expected!.flatMap(value => [value, value, value, 255])));
  expect(bytes).toEqual(original);
});

it.each([254, 255, 766, 767, 1790, 1791, 4096, 70000])("decodes %i literal codes across dictionary widths and bounded transfers", length => {
  const literals = Array.from({ length }, (_, index) => index % 256);
  // TIFF switches the following code to 10/11/12 bits after 254/766/1790 literals.
  const widths = Array.from({ length: length + 1 }, (_, index) => index < 254 ? 9 : index < 766 ? 10 : index < 1790 ? 11 : 12);
  const bytes = fixture(codes([256, ...literals, 257], [9, ...widths]), length);
  const result = decodeTiffImage(bytes);
  expect(result.data.length).toBe(length * 4);
  expect(result.data.every((value, index) => value === (index % 4 === 3 ? 255 : Math.floor(index / 4) % 256))).toBe(true);
});

it("bounds temporary byte allocations for repetitive TIFF LZW phrases", () => {
  const encoder = new RustLzwEncoder();
  const payload = Buffer.concat([...encoder.push(new Uint8Array(150000).fill(65), true)]);
  const bytes = fixture(payload, 150000), Original = Uint8Array;
  let temporaryBytes = 0, result: ReturnType<typeof decodeTiffImage>;
  vi.stubGlobal("Uint8Array", new Proxy(Original, { construct(target, args) {
    // The raster and strip are caller-sized; dictionary phrases must not grow JS scratch memory.
    if (typeof args[0] === "number" && args[0] <= 4096) temporaryBytes += args[0];
    return Reflect.construct(target, args);
  } }));
  try { result = decodeTiffImage(bytes); } finally { vi.unstubAllGlobals(); }
  expect(result.data.length).toBe(600000);
  expect(result.data.every((value, index) => value === (index % 4 === 3 ? 255 : 65))).toBe(true);
  expect(temporaryBytes).toBeLessThanOrEqual(65536);
});
