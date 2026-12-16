import { PagedStorage } from "@poe-code/safe-fs/storage";
import { readBytes } from "@poe-code/safe-fs/contracts";
import type { PdfIndexStorage } from "../cos/object-index.js";
import { PdfError } from "../errors.js";
import { PdfFileSource } from "../source.js";
import { deflatePngPixels, framePngChunks, pngIccChunk } from "./png-stream.js";

export interface PdfRetainedPngOptions {
  readonly iccProfile?: Uint8Array;
  /** Encode already-converted opaque pixels; transparent input retains RGBA. */
  readonly colorMode?: "rgb" | "gray" | "mono";
  readonly dpi?: number | undefined;
  readonly dpiY?: number | undefined;
  readonly pixelDensityDpi?: readonly [number, number];
  readonly chunkBytes?: number;
  /** Aggregate live pixel and compressed staging bytes. */
  readonly maxStagingBytes?: number;
  readonly maxOutputBytes?: number;
  /** Auto inspects pixels; opaque validates known-opaque raster output while compressing. */
  readonly alpha?: "auto" | "rgba" | "opaque";
  readonly signal?: AbortSignal;
}
function maximum(value: number | undefined): number {
  const result = value ?? Infinity;
  if (result !== Infinity && (!Number.isSafeInteger(result) || result < 0)) throw new RangeError("Invalid PNG byte limit");
  return Math.min(result, Number.MAX_SAFE_INTEGER);
}

/** Keep one bounded pixel scan outside the async generator's state machine. */
function opaqueAlpha(bytes: Uint8Array, start: number, end: number): boolean {
  for (let at = start; at < end; at += 4) if (bytes[at] !== 255) return false;
  return true;
}

/** Document-owner orchestration around pure PNG codecs. Pixel inspection and
 * compressed-length discovery use only caller-authorized retained staging. */
export async function* encodeRetainedPng(width: number, height: number, input: AsyncIterable<Uint8Array>, storage: PdfIndexStorage,
  options: PdfRetainedPngOptions = {}): AsyncGenerator<Uint8Array, void, void> {
  const signal = options.signal ?? new AbortController().signal; signal.throwIfAborted();
  if (options.alpha !== undefined && options.alpha !== "auto" && options.alpha !== "rgba" && options.alpha !== "opaque") throw new RangeError("Invalid PNG alpha mode");
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff) || !Number.isSafeInteger(width * height * 4)) throw new PdfError("E_LIMIT", "PNG dimension limit exceeded");
  const chunkBytes = options.chunkBytes ?? 65536;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) throw new RangeError("Invalid PNG chunk size");
  const stagingLimit = maximum(options.maxStagingBytes); const outputLimit = maximum(options.maxOutputBytes);
  const dpi = options.dpi ?? options.pixelDensityDpi?.[0], dpiY = options.dpiY ?? options.pixelDensityDpi?.[1];
  const profileReservation = options.iccProfile ? storage.memoryBudget?.reserve(options.iccProfile.length * 3 + 65536) : undefined;
  try {
  const profileChunk = options.iccProfile ? pngIccChunk(options.iccProfile) : undefined;
  const framingBytes = (dpi === undefined ? 57 : 78) + (profileChunk?.length ?? 0);
  if (outputLimit < framingBytes) throw new PdfError("E_LIMIT", "PNG output byte limit exceeded");
  let opaque = options.alpha !== "rgba"; let inputBytes = 0, inspected = 0;
  const expected = width * height * 4;
  let pixels: PdfFileSource | undefined; let compressed: PdfFileSource | undefined; let failed = false;
  async function* inspect(): AsyncGenerator<Uint8Array> {
    for await (const bytes of readBytes(input, signal)) {
      if (bytes.length > Number.MAX_SAFE_INTEGER - inputBytes) throw new PdfError("E_LIMIT", "PNG input byte limit exceeded");
      if (opaque) for (let at = (3 - inputBytes % 4 + 4) % 4; at < bytes.length;) {
        const end = Math.min(bytes.length, at + (262144 - inspected) * 4);
        if (!opaqueAlpha(bytes, at, end)) { opaque = false; break; }
        inspected += Math.ceil((end - at) / 4);
        at = end;
        if (inspected === 262144) {
          inspected = 0;
          await new Promise<void>(resolve => setTimeout(resolve, 0)); signal.throwIfAborted();
        }
      }
      const take = Math.max(0, Math.min(bytes.length, expected - inputBytes)); inputBytes += bytes.length;
      if (take) yield bytes.subarray(0, take);
    }
  }
  try {
    if (options.alpha === "opaque") {
      async function* checked() {
        for await (const bytes of inspect()) {
          if (!opaque) throw new PdfError("E_PARSE", "PNG opaque input contains transparency");
          yield bytes;
        }
        if (!opaque || inputBytes !== expected) throw new PdfError("E_PARSE", "PNG opaque input length or alpha mismatch");
      }
      // Use the same default bounded cache as retained sources, but dirty
      // pages spill only on eviction instead of writing then immediately reading
      // a complete compressed stream. Backing remains the caller's filesystem.
      const cache = new PagedStorage({ ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), fs: storage.fs, cwd: storage.directory, env: {}, signal });
      const start = cache.allocate(0); let length = 0, failed = false;
      try {
        const maximum = Math.min(stagingLimit, outputLimit - framingBytes, 0xffffffff);
        for await (const bytes of deflatePngPixels(width, height, checked(), true, chunkBytes, signal, options.colorMode)) {
          if (bytes.length > maximum - length) throw new PdfError("E_LIMIT", "PNG staging or output byte limit exceeded");
          const at = cache.allocate(bytes.length); await cache.write(at, bytes); length += bytes.length;
        }
        async function* contents() {
          for (let at = 0; at < length; at += Math.min(chunkBytes, 16384)) {
            signal.throwIfAborted();
            yield await cache.read(start + at, Math.min(chunkBytes, 16384, length - at));
          }
        }
        yield* framePngChunks(width, height, true, length, contents(), chunkBytes, signal, dpi, dpiY, options.colorMode, profileChunk);
      } catch (error) { failed = true; throw error; }
      finally { await cache.close().catch(error => { if (!failed) throw error; }); }
      return;
    } else {
      pixels = await PdfFileSource.fromStream(storage.fs, storage.directory, inspect(), { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), chunkBytes, maxInputBytes: stagingLimit, ...(signal ? { signal } : {}) });
      opaque &&= inputBytes >= height * (width * 3 + 1);
      compressed = await PdfFileSource.fromStream(storage.fs, storage.directory,
        deflatePngPixels(width, height, pixels.stream(0, pixels.size, signal), opaque, chunkBytes, signal, options.colorMode),
        { ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}), chunkBytes, maxInputBytes: Math.min(stagingLimit - pixels.size, outputLimit - framingBytes, 0xffffffff), ...(signal ? { signal } : {}) });
      await pixels.close(); pixels = undefined;
    }
    yield* framePngChunks(width, height, opaque, compressed.size, compressed.stream(0, compressed.size, signal), chunkBytes, signal, dpi, dpiY, options.colorMode, profileChunk);
  } catch (error) { failed = true; throw error; }
  finally {
    const results = await Promise.allSettled([compressed?.close(), pixels?.close()]);
    if (!failed) for (const result of results) if (result.status === "rejected") await Promise.reject(result.reason);
  }
  } finally { profileReservation?.(); }
}
