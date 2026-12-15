import { apngSteps, blendApngPixels, readImageMetadata, type RetainedImageMetadata, type SharpInputOptions, decodeImage, decodeImageToStorage, type RgbaImage, type StoredRgbaImage, type ImageByteSource, type ImageByteStorage } from "@poe-code/image-ast/portable";
import { runYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";

export function* decodeApngSteps(bytes: Uint8Array): Generator<void, RgbaImage[], void> {
  const steps = apngSteps(bytes.length), frames: RgbaImage[] = [], delays: number[] = [];
  let next = steps.next(), chunks: Uint8Array[] = [], canvas: Uint8Array | Uint16Array | undefined;
  while (!next.done) {
    yield;
    const step = next.value;
    if (step.kind === "read") { next = steps.next(bytes.subarray(step.position, step.position + step.length)); continue; }
    if (step.kind === "chunk") chunks.push(step.bytes);
    else {
      const f = step.frame, encoded = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
      let offset = 0; for (const chunk of chunks) { encoded.set(chunk, offset); offset += chunk.length; }
      chunks = [];
      const decoded = decodeImage(encoded);
      const pixels = decoded.data16 ?? decoded.data;
      canvas ??= decoded.data16 ? new Uint16Array(f.canvasWidth * f.canvasHeight * 4) : new Uint8Array(f.canvasWidth * f.canvasHeight * 4);
      const previous = canvas, output = canvas.slice();
      for (let row = 0; row < f.height; row++) {
        yield;
        const offset = ((f.y + row) * f.canvasWidth + f.x) * 4;
        blendApngPixels(output.subarray(offset, offset + f.width * 4), pixels.subarray(row * f.width * 4, (row + 1) * f.width * 4), f.blend);
      }
      delays.push(f.delay);
      // Frames are full display canvases; clear them before composing the next one.
      frames.push({ ...decoded, disposal: 2, width: f.canvasWidth, height: f.canvasHeight, data: output instanceof Uint16Array ? Uint8Array.from(output, sample => Math.round(sample / 257)) : output, ...(output instanceof Uint16Array ? { data16: output } : {}), hasAlpha: true, channels: 4, depth: decoded.data16 ? "ushort" : "uchar", space: decoded.data16 ? "rgb16" : "srgb", delay: delays, loop: f.loop });
      canvas = f.dispose === 2 ? previous : output.slice();
      if (f.dispose === 1) for (let row = 0; row < f.height; row++) {
        const offset = ((f.y + row) * f.canvasWidth + f.x) * 4; canvas.fill(0, offset, offset + f.width * 4);
      }
    }
    next = steps.next(new Uint8Array());
  }
  return frames;
}

/** Validate once; retain only metadata PNGs and frame delays in the input's bounded storage. */
export async function createApngMetadataReader(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal) {
  const steps = apngSteps(source.size, true), io = { signal };
  let next = steps.next(), chunks: Uint8Array[] = [];
  let index = 0, pages = 0, width = 0, height = 0, loop = 0;
  const record = new Uint8Array(24), view = new DataView(record.buffer);
  let effects = 0;
  while (!next.done) {
    // Bound task scheduling by parser work, even when host clocks are frozen.
    if (effects++ % 256 === 0) await yieldTurn(signal);
    else runYieldCheckpoint(signal);
    const step = next.value;
    if (step.kind === "read") { next = steps.next(await source.read(step.position, step.length, io)); continue; }
    if (step.kind === "chunk" && step.bytes.length === 25 && String.fromCharCode(...step.bytes.subarray(4, 8)) === "IHDR") {
      const header = step.bytes.subarray(8), depth = header[8]!, color = header[9]!;
      const allowedDepths: Record<number, readonly number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      if (!allowedDepths[color]?.includes(depth) || header[10] !== 0 || header[11] !== 0 || header[12]! > 1) throw new Error("Unsupported PNG encoding");
    }
    // Metadata traversal emits only the PNG signature, IHDR, bounded PLTE/tRNS,
    // and IEND, with no compressed payload or frame table.
    if (step.kind === "chunk") chunks.push(step.bytes);
    if (step.kind === "frame") {
      const encoded = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
      let offset = 0; for (const chunk of chunks) { encoded.set(chunk, offset); offset += chunk.length; }
      chunks = [];
      readImageMetadata(encoded);
      const f = step.frame;
      if (!pages) {
        pages = f.pages; width = f.canvasWidth; height = f.canvasHeight; loop = f.loop;
        index = storage.allocate(pages * record.length);
      }
      const position = storage.allocate(encoded.length);
      await storage.write(position, encoded, io);
      view.setFloat64(0, position, true); view.setFloat64(8, encoded.length, true); view.setFloat64(16, f.delay, true);
      await storage.write(index + f.index * record.length, record, io);
    }
    next = steps.next(new Uint8Array());
  }
  // Publish the reader only after late sequence, bounds and frame-count validation.
  return async (options: SharpInputOptions): Promise<RetainedImageMetadata & { disposal: number }> => {
    signal.throwIfAborted();
    const page = options.page ?? 0;
    if (!Number.isSafeInteger(page) || page < 0 || page >= pages) throw new Error(`invalid image index ${page}`);
    const entry = await storage.read(index + page * record.length, record.length, io);
    const range = new DataView(entry.buffer, entry.byteOffset, entry.byteLength);
    const position = range.getFloat64(0, true), length = range.getFloat64(8, true), delay = range.getFloat64(16, true);
    const metadata = readImageMetadata(await storage.read(position, length, io), options), highDepth = metadata.depth === "ushort";
    const limit = options.limitInputPixels;
    if (typeof limit === "number" && limit !== 0 && width * height > limit)
      throw new Error(`Input image exceeds pixel limit (${width}x${height} > ${limit})`);
    signal.throwIfAborted();
    // Match readApng's full display canvases, including partial frame offsets
    // and the omitted nonanimated default image. No pixel storage is implied.
    return { ...metadata, format: "apng", width, height,
      hasAlpha: true, channels: 4, depth: highDepth ? "ushort" : "uchar", space: highDepth ? "rgb16" : "srgb",
      disposal: 2, pages, loop, storedDelay: { length: pages, async at() { signal.throwIfAborted(); return delay; } } };
  };
}

export async function readApng(source: ImageByteSource, storage: ImageByteStorage, signal: AbortSignal, visit: (image: StoredRgbaImage, index: number, pages: number) => Promise<void>): Promise<void> {
  const steps = apngSteps(source.size);
  let next = steps.next(), start = storage.allocate(0), size = 0, canvas: number | undefined;
  while (!next.done) {
    await yieldTurn(signal);
    const step = next.value;
    if (step.kind === "read") { next = steps.next(await source.read(step.position, step.length, { signal })); continue; }
    if (step.kind === "chunk") { await storage.write(storage.allocate(step.bytes.length), step.bytes); size += step.bytes.length; }
    else {
      const f = step.frame, base = start;
      const decoded = await decodeImageToStorage({ size, read: (position, length) => storage.read(base + position, length) }, storage, signal);
      const sampleBytes = decoded.storedData16 ? 2 : 1;
      const length = f.canvasWidth * f.canvasHeight * 4 * sampleBytes;
      if (!Number.isSafeInteger(length)) throw new Error("Invalid APNG canvas size");
      const output = storage.allocate(length);
      for (let offset = 0; offset < length; offset += 16384) {
        await yieldTurn(signal);
        const count = Math.min(16384, length - offset);
        await storage.write(output + offset, canvas === undefined ? new Uint8Array(count) : await storage.read(canvas + offset, count));
      }
      // Accumulate bytes across rows so narrow frames do not schedule a task per pixel.
      // Start with a task opportunity and keep checking budgets between every block.
      let work = 16384;
      for (let row = 0; row < f.height; row++) for (let x = 0; x < f.width; x += 4096) {
        if (work >= 16384) { await yieldTurn(signal); work = 0; }
        else runYieldCheckpoint(signal);
        const count = Math.min(4096, f.width - x) * 4 * sampleBytes, offset = ((f.y + row) * f.canvasWidth + f.x + x) * 4 * sampleBytes;
        work += count;
        const pixels = new Uint8Array(await storage.read(output + offset, count));
        const sourcePixels = new Uint8Array(await storage.read((decoded.storedData16?.position ?? decoded.position) + (row * f.width + x) * 4 * sampleBytes, count));
        blendApngPixels(sampleBytes === 2 ? new Uint16Array(pixels.buffer) : pixels, sampleBytes === 2 ? new Uint16Array(sourcePixels.buffer) : sourcePixels, f.blend);
        await storage.write(output + offset, pixels);
      }
      const position = sampleBytes === 2 ? storage.allocate(length / 2) : output;
      if (sampleBytes === 2) for (let offset = 0; offset < length; offset += 16384) {
        await yieldTurn(signal);
        const bytes = new Uint8Array(await storage.read(output + offset, Math.min(16384, length - offset)));
        await storage.write(position + offset / 2, Uint8Array.from(new Uint16Array(bytes.buffer), sample => Math.round(sample / 257)));
      }
      // Match the buffered decoder: original APNG disposal is already applied.
      await visit({ ...decoded, disposal: 2, position, ...(sampleBytes === 2 ? { storedData16: { position: output, length: length / 2 } } : {}), width: f.canvasWidth, height: f.canvasHeight, hasAlpha: true, channels: 4, depth: sampleBytes === 2 ? "ushort" : "uchar", space: sampleBytes === 2 ? "rgb16" : "srgb", loop: f.loop, storedDelay: { length: f.pages, async at() { return f.delay; } } }, f.index, f.pages);
      if (f.dispose !== 2) {
        canvas = output;
        if (f.dispose === 1) {
          // The emitted frame must remain immutable for later sequence operations.
          canvas = storage.allocate(length);
          for (let offset = 0; offset < length; offset += 16384) {
            await yieldTurn(signal);
            await storage.write(canvas + offset, await storage.read(output + offset, Math.min(16384, length - offset)));
          }
          work = 16384;
          for (let row = 0; row < f.height; row++) for (let x = 0; x < f.width; x += 4096) {
            if (work >= 16384) { await yieldTurn(signal); work = 0; }
            else runYieldCheckpoint(signal);
            const count = Math.min(4096, f.width - x) * 4 * sampleBytes;
            work += count;
            await storage.write(canvas + ((f.y + row) * f.canvasWidth + f.x + x) * 4 * sampleBytes, new Uint8Array(count));
          }
        }
      }
      start = storage.allocate(0); size = 0;
    }
    next = steps.next(new Uint8Array());
  }
}
