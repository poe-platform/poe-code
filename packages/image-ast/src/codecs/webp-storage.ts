import { webpFrameBounds, webpFramePixels, type WebpRectangle } from "./webp-animation-bounds.js";
import { losslessAnalysis } from "./webp-lossless.js";
import { assembleLossyWebp, encodeLossyWebp } from "./webp-lossy.js";
import type { StoredRgbaImage, ImageByteStorage } from "./png-storage.js";
import { Pixels } from "../ops/storage-raster.js";
import { defaultRuntime } from "@poe-code/compression";
import { createWebpAnimation, createWebpEncoder } from "./webp.js";
/** Pull-driven RIFF output; alpha admission scans bounded caller-backed pages. */
export async function* encodeWebpFromStorage(
  image: StoredRgbaImage,
  storage: ImageByteStorage,
  signal: AbortSignal,
  options?: Parameters<typeof createWebpEncoder>[2]
) {
  signal.throwIfAborted();
  const length = image.width * image.height * 4;
  if (
    !Number.isSafeInteger(image.width) ||
    image.width <= 0 ||
    image.width > 16384 ||
    !Number.isSafeInteger(image.height) ||
    image.height <= 0 ||
    (options?.pageHeight ?? image.pageHeight ?? image.height) > 16384 ||
    !Number.isSafeInteger(image.position) ||
    image.position < 0 ||
    !Number.isSafeInteger(length) ||
    !Number.isSafeInteger(image.position + length)
  )
    throw new RangeError("Invalid WebP backing allocation");
  const pixels = new Pixels(image, storage, signal);
  const read = async (offset: number, length: number): Promise<Uint8Array> => {
    if (!image.storedData16) return pixels.read(offset, length);
    const result = new Uint8Array(length);
    for (let start = 0; start < length; start += 2048) {
      signal.throwIfAborted();
      const count = Math.min(2048, length - start);
      const bytes = await storage.read(image.storedData16.position + (offset + start) * 2, count * 2, { signal });
      signal.throwIfAborted();
      if (!(bytes instanceof Uint8Array) || bytes.length !== count * 2)
        throw new Error("Truncated image backing storage");
      const samples = new Uint16Array(new Uint8Array(bytes).buffer);
      for (let index = 0; index < count; index++) result[start + index] = Math.round(samples[index]! / 257);
    }
    return result;
  };
  if (options?.lossless === false) {
    const height = options.pageHeight ?? image.pageHeight ?? image.height;
    if (!Number.isInteger(height) || height <= 0 || height > 16383 || image.height % height !== 0 || image.width > 16383)
      throw new RangeError("Invalid lossy WebP dimensions");
    const frameLength = image.width * height * 4;
    const frames: Uint8Array[] = [], delays: number[] = [];
    for (let frame = 0; frame < image.height / height; frame++) {
      const data = new Uint8Array(frameLength);
      for (let at = 0; at < frameLength; at += 4096) {
        data.set(await read(frame * frameLength + at, Math.min(4096, frameLength - at)), at);
        if (at % 65536 === 0) await defaultRuntime.yieldTurn(signal);
      }
      signal.throwIfAborted();
      frames.push(encodeLossyWebp({ width: image.width, height, data }, { filterSharpness: options.filterSharpness ?? 0, filterType: options.filterType ?? 1, partitionLimit: options.partitionLimit ?? 0, segments: options.segments ?? 4, filterStrength: options.filterStrength ?? 60, preprocessing: options.preprocessing ?? 0, lowMemory: options.lowMemory ?? false, smartSubsample: options.smartSubsample ?? false, alphaCompression: options.alphaCompression ?? 1, alphaQuality: options.alphaQuality ?? 100, quality: options.quality ?? 80, effort: options.effort ?? 4 }));
      delays.push(typeof options.delay === "number" ? options.delay : options.delay?.[frame] ?? await image.storedDelay?.at(frame, { signal }) ?? image.delay?.[frame] ?? 0);
    }
    const bytes = assembleLossyWebp(image, frames, height, delays, options);
    for (let at = 0; at < bytes.length; at += 4096) {
      signal.throwIfAborted();
      yield bytes.slice(at, at + 4096);
      if (at % 65536 === 0) await defaultRuntime.yieldTurn(signal);
    }
    return;
  }
  let hasAlpha = false;
  for (let at = 0; at < length && !hasAlpha; at += 4096) {
    const bytes = await read(at, Math.min(4096, length - at));
    for (let i = 3; i < bytes.length; i += 4)
      if (bytes[i]! < 255) {
        hasAlpha = true;
        break;
      }
    if (at % 65536 === 0) await defaultRuntime.yieldTurn(signal);
  }
  const height = options?.pageHeight ?? image.pageHeight ?? image.height;
  if (!Number.isInteger(height) || height <= 0 || height > 16384 || image.height % height !== 0)
    throw new RangeError("Invalid WebP page height");
  const frameLength = image.width * height * 4;
  const pages = image.height / height;
  async function* framePixels(frame: number, bounds?: WebpRectangle) {
    const steps = webpFramePixels(image.width, height, options?.webpNearLossless, options?.effort, options?.webpExact, bounds);
    let next = steps.next(), work = 0;
    while (!next.done) {
      signal.throwIfAborted();
      if (++work % 16 === 0) await defaultRuntime.yieldTurn(signal);
      if ("data" in next.value) { yield next.value.data; next = steps.next(); }
      else {
        const bytes = await read(frame * frameLength + next.value.position, next.value.length);
        signal.throwIfAborted();
        next = steps.next(bytes);
      }
    }
  }
  const analyze = async (frame: number) => {
    let bounds: WebpRectangle | undefined;
    if (pages > 1) {
      const scan = webpFrameBounds(image.width, options?.webpExact !== false);
      for await (const bytes of framePixels(frame)) scan.pixels(bytes);
      bounds = scan.finish();
    }
    const analysis = losslessAnalysis(bounds?.width ?? image.width, options?.effort ?? 4, options?.webpExact !== false);
    for await (const bytes of framePixels(frame, bounds)) analysis.pixels(bytes);
    return { bounds, analysis: analysis.finish() };
  };
  // Size every frame through caller reads before emitting RIFF. Re-scan later
  // frames instead of retaining a frame table or another animation raster.
  const first = await analyze(0);
  let frameBytes = 8 + first.analysis.length + (first.analysis.length & 1);
  for (let frame = 1; frame < pages; frame++) {
    const size = (await analyze(frame)).analysis.length;
    frameBytes += 8 + size + (size & 1);
  }
  const animation = createWebpAnimation(image, hasAlpha, options, frameBytes);
  if (animation) yield animation.header;
  for (let frame = 0; frame < pages; frame++) {
    const delay = typeof options?.delay === "number" ? options.delay : options?.delay?.[frame] ?? await image.storedDelay?.at(frame, { signal }) ?? image.delay?.[frame] ?? 0;
    const { bounds, analysis } = frame === 0 ? first : await analyze(frame);
    const encoder = animation ? animation.frame(delay, analysis, bounds!) : createWebpEncoder(image, hasAlpha, options, analysis);
    signal.throwIfAborted();
    yield encoder.header;
    for await (const bytes of framePixels(frame, bounds)) yield encoder.pixels(bytes);
    signal.throwIfAborted();
    yield encoder.finish();
  }
  if (animation) yield animation.tail;
}
