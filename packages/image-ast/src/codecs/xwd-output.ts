import type { RgbaImage } from "../ast.js";
import type { ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { defaultRuntime } from "@poe-code/compression";

/** Version-7 ZPixmap: indexed pixels or 24-bit RGB with 32-bit row alignment. */
function* xwdChunks(image: Pick<RgbaImage, "width" | "height" | "isPalette">, sampleBytes: number): Generator<number | Uint8Array, void, Uint8Array | Uint16Array | Float64Array> {
  const { width, height } = image;
  const chunkSize = 4096 / sampleBytes;
  const quantum = (value: number): number => sampleBytes === 8
    ? Math.round(Math.max(0, Math.min(65535, Math.fround(value * 257))))
    : sampleBytes === 2 ? value : value * 257;
  // A numeric RGB48 key keeps all low sample bits without unbounded pixel storage.
  const color = (data: Uint8Array | Uint16Array | Float64Array, offset: number): number =>
    quantum(data[offset]!) * 4294967296 + quantum(data[offset + 1]!) * 65536 + quantum(data[offset + 2]!);
  let palette = image.isPalette ? new Map<number, number>() : undefined;
  for (let offset = 0; palette && offset < width * height * 4; offset += chunkSize) {
    const data = yield offset;
    for (let i = 0; i < data.length; i += 4) {
      const key = color(data, i);
      if (!palette.has(key)) {
        if (palette.size === 256) { palette = undefined; break; }
        palette.set(key, palette.size);
      }
    }
  }
  const padding = palette ? 0 : (4 - width * 3 % 4) % 4;
  const header = new Uint8Array(101), view = new DataView(header.buffer);
  const fields = [
    header.length, 7, 2, palette ? 8 : 24, width, height, 0,
    1, palette ? 8 : 32, 1, palette ? 8 : 32, palette ? 8 : 24, palette ? width : width * 3 + padding, palette ? 3 : 4,
    palette ? 0 : 0xff0000, palette ? 0 : 0xff00, palette ? 0 : 0xff, 8, palette?.size ?? 256, palette?.size ?? 0,
    width, height, 0, 0, 0
  ];
  fields.forEach((value, index) => view.setUint32(index * 4, value));
  yield header; // The fixed header is followed by an empty, NUL-terminated window name.
  if (palette) {
    const records = new Uint8Array(palette.size * 12), colors = new DataView(records.buffer);
    for (const [key, index] of palette) {
      const offset = index * 12;
      colors.setUint32(offset, index);
      colors.setUint16(offset + 4, Math.floor(key / 4294967296));
      colors.setUint16(offset + 6, Math.floor(key / 65536) % 65536);
      colors.setUint16(offset + 8, key % 65536);
      records[offset + 10] = 7; // DoRed | DoGreen | DoBlue.
    }
    yield records;
  }
  for (let offset = 0; offset < width * height * 4; offset += chunkSize) {
    const data = yield offset;
    const first = offset / 4, count = data.length / 4;
    const rows = Math.floor((first + count) / width) - Math.floor(first / width);
    const bytes = new Uint8Array(count * (palette ? 1 : 3) + rows * padding);
    let position = 0;
    for (let pixel = 0; pixel < count; pixel++) {
      if (palette) bytes[position++] = palette.get(color(data, pixel * 4))!;
      else {
        for (let channel = 0; channel < 3; channel++) bytes[position++] = Math.round(quantum(data[pixel * 4 + channel]!) / 257);
      }
      if ((first + pixel + 1) % width === 0) position += padding;
    }
    yield bytes;
  }
}

export function encodeXwdImage(image: RgbaImage): Uint8Array {
  const data = image.isPalette ? image.evaluateSamples ?? image.data16 ?? image.data : image.data;
  const chunkSize = 4096 / data.BYTES_PER_ELEMENT;
  const chunks: Uint8Array[] = [], steps = xwdChunks(image, data.BYTES_PER_ELEMENT);
  let step = steps.next(), size = 0;
  while (!step.done) {
    if (typeof step.value === "number") step = steps.next(data.subarray(step.value, step.value + chunkSize));
    else { chunks.push(step.value); size += step.value.length; step = steps.next(); }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

export async function* encodeXwdFromStorage(image: StoredRgbaImage, storage: ImageByteStorage, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const working = image.isPalette ? image.storedEvaluateSamples : undefined;
  const source16 = image.isPalette ? image.storedData16 : undefined;
  const sampleBytes = working !== undefined ? 8 : source16 ? 2 : 1;
  const steps = xwdChunks(image, sampleBytes);
  let step = steps.next();
  while (!step.done) {
    await defaultRuntime.yieldTurn(signal);
    signal.throwIfAborted();
    if (typeof step.value === "number") {
      const length = Math.min(4096, (image.width * image.height * 4 - step.value) * sampleBytes);
      const data = await storage.read((working ?? source16?.position ?? image.position) + step.value * sampleBytes, length, { signal });
      signal.throwIfAborted();
      if (data.length !== length) throw new Error("Truncated XWD pixel storage");
      step = steps.next(working !== undefined ? new Float64Array(new Uint8Array(data).buffer) : source16 ? new Uint16Array(new Uint8Array(data).buffer) : data);
    } else { yield step.value; step = steps.next(); }
  }
}
