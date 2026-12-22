import type { RgbaImage } from "../ast.js";
import type { ImageByteStorage, StoredRgbaImage } from "./png-storage.js";
import { defaultRuntime } from "@poe-code/compression";
import { XPM_COLOR_NAMES } from "./xpm-colors.js";

// ImageMagick's 92 XPM symbols exclude C string quotes, escapes and question marks.
const symbols = " .XoO+@#$%&*=-;:>,<1234567890qwertyuipasdfghjklzxcvbnmMNBVCZASDFGHJKLPIUYTREWQ!~^/()_`'][{}|";

/** Indexed images keep their colormap; direct images scan before writing pixels. */
function* xpmChunks(image: Pick<RgbaImage, "width" | "height" | "hasAlpha" | "indexedColors">, filename = "image", indexed = false, sampleRange?: number): Generator<{ offset: number; length: number; samples?: true } | Uint8Array, void, Uint8Array | Uint16Array | Float32Array | Float64Array> {
  const palette = new Map<number, string>(), encoder = new TextEncoder();
  const stride = indexed ? 1 : 4;
  let transparent = -1, alpha = -1;
  if (indexed && image.hasAlpha) for (const [index, value] of image.indexedColors!.entries()) {
    // Native XPM chooses the greatest non-opaque alpha, keeping the first tie.
    const candidate = value >>> 24;
    if (candidate < 255 && candidate > alpha) { transparent = index; alpha = candidate; }
  }
  const fractional = new Set<number>();
  for (const [index, value] of (image.indexedColors ?? []).entries()) palette.set(indexed ? index : image.hasAlpha && (value >>> 24) < 128 ? -1 : value & 0xffffff, "");
  const color = (data: ArrayLike<number>, i: number): number => image.hasAlpha && data[i + 3]! < 128 ? -1 : data[i]! * 65536 + data[i + 1]! * 256 + data[i + 2]!;
  // Inspect working samples before choosing names, even for an existing colormap.
  // A fractional color can round to a named byte RGB without matching that name.
  const scanSize = sampleRange ? 128 * stride : 4096;
  if (!indexed || sampleRange) for (let offset = 0; offset < image.width * image.height * stride; offset += scanSize) {
    const data = (yield { offset, length: Math.min(scanSize, image.width * image.height * stride - offset) }).slice();
    const samples = sampleRange ? yield { offset: offset / stride * 4, length: data.length / stride * 4, samples: true } : undefined;
    for (let i = 0; i < data.length; i += stride) {
      const rgb = indexed ? image.indexedColors![data[i]!]! & 0xffffff : color(data, i);
      if (!indexed) palette.set(rgb, "");
      if (samples && rgb !== -1) for (let channel = 0; channel < 3; channel++) {
        const byte = rgb >>> (16 - channel * 8) & 255;
        if (Math.fround(samples[i / stride * 4 + channel]! * 65535 / sampleRange!) !== byte * 257) fractional.add(indexed ? data[i]! : rgb);
      }
    }
  }
  let cpp = 1;
  while (symbols.length ** cpp < palette.size) cpp++;
  const basename = filename.slice(filename.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  const stem = dot > 0 ? basename.slice(0, dot) : basename;
  const name = Array.from(encoder.encode(stem), (byte, index) =>
    (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122) || (index > 0 && byte >= 48 && byte <= 57)
      ? String.fromCharCode(byte) : "_").join("") || "_";
  yield encoder.encode(`/* XPM */\nstatic char *${name}[] = {\n/* columns rows colors chars-per-pixel */\n"${image.width} ${image.height} ${palette.size} ${cpp} ",\n`);
  let index = 0;
  for (const value of palette.keys()) {
    let key = "", remaining = index++;
    for (let i = 0; i < cpp; i++) { key += symbols[remaining % symbols.length]; remaining = Math.floor(remaining / symbols.length); }
    palette.set(value, key);
    const rgb = indexed ? value === transparent ? -1 : image.indexedColors![value]! & 0xffffff : value;
    yield encoder.encode(`"${key} c ${rgb === -1 ? "None" : (!fractional.has(value) ? XPM_COLOR_NAMES.get(rgb) : undefined) ?? `#${rgb.toString(16).padStart(6, "0").toUpperCase()}`}",\n`);
  }
  yield encoder.encode("/* pixels */\n");
  for (let offset = 0; offset < image.width * image.height * stride; offset += 4096) {
    const data = yield { offset, length: Math.min(4096, image.width * image.height * stride - offset) };
    let text = "";
    for (let i = 0; i < data.length; i += stride) {
      const pixel = (offset + i) / stride;
      if (pixel % image.width === 0) text += '"';
      text += palette.get(indexed ? data[i]! : color(data, i))!;
      if ((pixel + 1) % image.width === 0) text += pixel + 1 === image.width * image.height ? '"\n' : '",\n';
    }
    yield encoder.encode(text);
  }
  yield encoder.encode("};\n");
}

export function encodeXpmImage(image: RgbaImage, filename?: string): Uint8Array {
  const indices = image.isPalette && image.indexedColors?.length ? image.pngIndices : undefined;
  const samples = image.evaluateSamples ?? image.dataFloat ?? image.data16;
  const chunks: Uint8Array[] = [], steps = xpmChunks(image, filename, !!indices, image.evaluateSamples ? 255 : image.dataFloat ? 1 : image.data16 ? 65535 : undefined);
  let step = steps.next(), size = 0;
  while (!step.done) {
    if (!(step.value instanceof Uint8Array)) {
      const source = step.value.samples ? samples! : indices ?? image.data;
      step = steps.next(source.subarray(step.value.offset, step.value.offset + step.value.length));
    } else { chunks.push(step.value); size += step.value.length; step = steps.next(); }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

export async function* encodeXpmFromStorage(image: StoredRgbaImage, storage: ImageByteStorage, signal: AbortSignal, filename?: string): AsyncGenerator<Uint8Array> {
  const indices = image.isPalette && image.indexedColors?.length ? image.storedPngIndices : undefined;
  const samplePosition = image.storedEvaluateSamples ?? image.storedDataFloat?.position ?? image.storedData16?.position;
  const SampleArray = image.storedEvaluateSamples !== undefined ? Float64Array : image.storedDataFloat ? Float32Array : Uint16Array;
  const steps = xpmChunks(image, filename, !!indices, samplePosition === undefined ? undefined : image.storedEvaluateSamples !== undefined ? 255 : image.storedDataFloat ? 1 : 65535);
  let step = steps.next();
  while (!step.done) {
    await defaultRuntime.yieldTurn(signal);
    signal.throwIfAborted();
    if (!(step.value instanceof Uint8Array)) {
      const { offset, length, samples } = step.value;
      const stride = samples ? SampleArray.BYTES_PER_ELEMENT : 1;
      const position = samples ? samplePosition! : indices?.position ?? image.position;
      const bytes = await storage.read(position + offset * stride, length * stride, { signal });
      signal.throwIfAborted();
      if (bytes.length !== length * stride) throw new Error("Truncated XPM pixel storage");
      step = steps.next(samples ? new SampleArray(bytes.slice().buffer) : bytes);
    } else { yield step.value; step = steps.next(); }
  }
}
