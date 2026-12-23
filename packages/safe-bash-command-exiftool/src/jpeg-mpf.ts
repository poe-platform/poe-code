import type { Resources } from "./resources.js";

/** MP offsets are relative to the MP TIFF header, except the first image at zero. */
export function mpfImages(input: Uint8Array, tiff: Uint8Array, base: number, resources: Resources): { start: number; end: number; document: number }[] {
  resources.admit("work", tiff.length);
  if (tiff.length < 8) throw new Error("Truncated MPF header");
  const little = tiff[0] === 73 && tiff[1] === 73;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.length);
  if ((!little && (tiff[0] !== 77 || tiff[1] !== 77)) || view.getUint16(2, little) !== 42) throw new Error("Invalid MPF header");
  const directory = view.getUint32(4, little);
  if (directory < 8 || directory > tiff.length - 2) throw new Error("Invalid MPF directory");
  const count = view.getUint16(directory, little);
  if (count * 12 + 6 > tiff.length - directory) throw new Error("Truncated MPF directory");
  let images: number | undefined, entries: number | undefined, length = 0;
  for (let index = 0; index < count; index++) {
    const offset = directory + 2 + index * 12;
    const tag = view.getUint16(offset, little);
    const type = view.getUint16(offset + 2, little);
    const size = view.getUint32(offset + 4, little);
    if (tag === 0xb001) {
      if (type !== 4 || size !== 1 || images !== undefined) throw new Error("Invalid MPF image count");
      images = view.getUint32(offset + 8, little);
    }
    if (tag === 0xb002) {
      if (type !== 7 || entries !== undefined) throw new Error("Invalid MPF entries");
      entries = view.getUint32(offset + 8, little);
      length = size;
    }
  }
  // MP attribute directories need not contain an image index.
  if (images === undefined && entries === undefined) return [];
  if (!images || entries === undefined || length !== images * 16 || entries < 8 || length > tiff.length - entries) throw new Error("Invalid MPF index");
  resources.admit("work", images);
  resources.admit("retained", images * 64);
  const result: { start: number; end: number; document: number }[] = [];
  for (let index = 0; index < images; index++) {
    const offset = entries + index * 16;
    const attributes = view.getUint32(offset, little);
    const size = view.getUint32(offset + 4, little);
    const relative = view.getUint32(offset + 8, little);
    if (index === 0) {
      if (relative !== 0) throw new Error("Invalid MPF primary offset");
      continue;
    }
    const start = base + relative;
    if (!relative || size < 4 || start < base + tiff.length || size > input.length - start) throw new Error("Invalid MPF image range");
    if ((attributes & 0x07000000) !== 0) continue;
    result.push({ start, end: start + size, document: index + 1 });
  }
  return result;
}
