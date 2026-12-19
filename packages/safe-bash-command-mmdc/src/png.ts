import { drainWork } from "./work.js";
import { RustDeflater, RustInflater } from "safe-bash-byte-codec-engine";
import { MermaidBudget, MermaidError } from "./contracts.js";
import { crc32 as rustCrc32 } from "safe-bash-checksum-engine/crc32";
import { adler32 as rustAdler32 } from "safe-bash-checksum-engine/adler32";

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

export function* crc32Steps(typeBytes: Uint8Array, dataBytes: Uint8Array): Generator<void, number, void> {
  yield;
  let c = 0;
  for (const bytes of [typeBytes, dataBytes]) {
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      c = rustCrc32(bytes.subarray(offset, offset + 16384), c);
      yield;
    }
  }
  return c;
}

export function crc32(typeBytes: Uint8Array, dataBytes: Uint8Array): number {
  return drainWork(crc32Steps(typeBytes, dataBytes));
}

export function* adler32Steps(data: Uint8Array): Generator<void, number, void> {
  yield;
  let checksum = 1;
  for (let offset = 0; offset < data.length; offset += 16384) {
    checksum = rustAdler32(data.subarray(offset, offset + 16384), checksum);
    yield;
  }
  return checksum;
}

export function adler32(data: Uint8Array): number {
  return drainWork(adler32Steps(data));
}

function* compressZlibDeflateSteps(raw: Uint8Array, budget?: MermaidBudget): Generator<void, Uint8Array, void> {
  budget?.chargeMemoryBytes(16384);
  const codec = new RustDeflater(15);
  const output = new Uint8Array(16384), chunks: Uint8Array[] = [];
  let offset = 0, length = 0;
  try {
    for (;;) {
      yield;
      const step = codec.push(raw.subarray(offset, offset + 16384), output, offset + 16384 >= raw.length);
      offset += step.read;
      if (step.written) { budget?.chargeMemoryBytes(step.written); chunks.push(output.slice(0, step.written)); length += step.written; }
      if (step.status === 1) break;
      if (step.status < 0 || !step.read && !step.written) throw new MermaidError("E_IO", step.message || "Unable to compress PNG data");
    }
  } finally { codec.close(); }
  budget?.chargeMemoryBytes(length);
  const compressed = new Uint8Array(length);
  let written = 0;
  for (const bytes of chunks) { compressed.set(bytes, written); written += bytes.length; yield; }
  return compressed;
}

function* makeChunkSteps(type: string, data: Uint8Array, budget?: MermaidBudget): Generator<void, Uint8Array, void> {
  yield;



  budget?.chargeMemoryBytes(16 + data.length);
  const typeBytes = new Uint8Array(4);
  for (let i = 0; i < 4; i++) typeBytes[i] = type.charCodeAt(i);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(typeBytes, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, (yield* crc32Steps(typeBytes, data)));
  return out;
}

export function* encodeRgbaToPngSteps(
  rgba: Uint8Array,
  width: number,
  height: number,
  budget?: MermaidBudget,
  destination: "output" | "intermediate" = "output"
): Generator<void, Uint8Array, void> {
  yield;

  let work = 0;

  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) {
    throw new MermaidError("E_ARGUMENT", "PNG dimensions must be positive integers");
  }
  if (rgba.byteLength !== width * height * 4) {
    throw new MermaidError("E_ARGUMENT", "RGBA buffer byteLength does not match width * height * 4");
  }

  const rowStride = width * 4;
  const filteredBytes = (rowStride + 1) * height;
  const canFilterInPlace = rgba.byteOffset === 0 && rgba.buffer.byteLength >= filteredBytes;
  budget?.chargeMemoryBytes(canFilterInPlace ? rowStride : filteredBytes);
  const filtered = canFilterInPlace ? new Uint8Array(rgba.buffer, 0, filteredBytes) : new Uint8Array(filteredBytes);
  const rowScratch = canFilterInPlace ? new Uint8Array(rowStride) : undefined;

  // Filter 1 (Sub) turns horizontal solid-color scanlines into zeros
  for (let step = 0; step < height; step++) {
    if (++work % 16384 === 0) yield;
    const y = canFilterInPlace ? height - 1 - step : step;
    budget?.chargeWork(width);
    const srcRow = y * rowStride;
    const dstRow = y * (rowStride + 1);
    let srcBuf = rgba;
    let srcBase = srcRow;
    if (rowScratch) {
      rowScratch.set(rgba.subarray(srcRow, srcRow + rowStride));
      srcBuf = rowScratch;
      srcBase = 0;
    }
    filtered[dstRow] = 1; // Filter type 1: Sub
    for (let x = 0; x < rowStride; x++) {
      if (++work % 16384 === 0) yield;

      const left = x >= 4 ? srcBuf[srcBase + x - 4]! : 0;
      filtered[dstRow + 1 + x] = (srcBuf[srcBase + x]! - left) & 0xff;
    }
  }

  const compressed = (yield* compressZlibDeflateSteps(filtered, budget));
  if (typeof (filtered.buffer as unknown as { transfer?: (n: number) => ArrayBuffer }).transfer === "function") {
    try { (filtered.buffer as unknown as { transfer: (n: number) => ArrayBuffer }).transfer(0); } catch { /* Releasing the scratch buffer is only an optimization. */ }
  }
  if (typeof (globalThis as { gc?: () => void }).gc === "function") {
    try { (globalThis as { gc?: () => void }).gc!(); } catch { /* Optional collection must not change encoded output. */ }
  }

  budget?.chargeMemoryBytes(13);
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8; // bit depth 8
  ihdr[9] = 6; // color type 6 (RGBA)
  ihdr[10] = 0; // compression 0
  ihdr[11] = 0; // filter 0
  ihdr[12] = 0; // interlace 0

  const ihdrChunk = (yield* makeChunkSteps("IHDR", ihdr, budget));
  const idatChunk = (yield* makeChunkSteps("IDAT", compressed, budget));
  const iendChunk = (yield* makeChunkSteps("IEND", new Uint8Array(0), budget));

  const totalLen = PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length;
  budget?.chargeMemoryBytes(totalLen);
  if (destination === "output") budget?.chargeOutputBytes(totalLen);

  const png = new Uint8Array(totalLen);
  let offset = 0;
  png.set(PNG_SIGNATURE, offset);
  offset += PNG_SIGNATURE.length;
  png.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  png.set(idatChunk, offset);
  offset += idatChunk.length;
  png.set(iendChunk, offset);

  return png;
}

export function encodeRgbaToPng(rgba: Uint8Array, width: number, height: number, budget?: MermaidBudget): Uint8Array {
  return drainWork(encodeRgbaToPngSteps(rgba, width, height, budget));
}

function inflateZlib(zlibData: Uint8Array, expectedLength: number): Uint8Array {
  const codec = new RustInflater(15), output = new Uint8Array(expectedLength);
  let read = 0, written = 0;
  try {
    for (;;) {
      const step = codec.push(zlibData.subarray(read), output.subarray(written));
      read += step.read;
      written += step.written;
      if (step.status === 1) {
        if (written !== expectedLength) throw new MermaidError("E_IO", "PNG scanline length does not match its dimensions");
        return output;
      }
      if (step.status < 0 || !step.read && !step.written) throw new MermaidError("E_IO", step.message || "Invalid PNG compressed data");
    }
  } finally { codec.close(); }
}

export function decodePngToRgba(png: Uint8Array): {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
} {
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (png[i] !== PNG_SIGNATURE[i]) {
      throw new MermaidError("E_IO", "Invalid PNG signature");
    }
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let offset = 8;
  let width = 0;
  let height = 0;
  const idatParts: Uint8Array[] = [];
  let totalIdat = 0;

  while (offset + 12 <= png.length) {
    const length = view.getUint32(offset);
    const typeBytes = png.subarray(offset + 4, offset + 8);
    const type = String.fromCharCode(
      typeBytes[0]!,
      typeBytes[1]!,
      typeBytes[2]!,
      typeBytes[3]!
    );
    const data = png.subarray(offset + 8, offset + 8 + length);
    const expectedCrc = view.getUint32(offset + 8 + length);
    if (crc32(typeBytes, data) !== expectedCrc) {
      throw new MermaidError("E_IO", `PNG chunk '${type}' failed CRC32 verification`);
    }
    if (type === "IHDR") {
      const ihdrView = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = ihdrView.getUint32(0);
      height = ihdrView.getUint32(4);
    } else if (type === "IDAT") {
      idatParts.push(data);
      totalIdat += data.length;
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }

  const zlibStream = new Uint8Array(totalIdat);
  let pos = 0;
  for (const part of idatParts) {
    zlibStream.set(part, pos);
    pos += part.length;
  }

  const rowStride = width * 4;
  const filtered = inflateZlib(zlibStream, (rowStride + 1) * height);
  const rgba = new Uint8Array(rowStride * height);

  for (let y = 0; y < height; y++) {
    const filterType = filtered[y * (rowStride + 1)]!;
    const srcRow = y * (rowStride + 1) + 1;
    const dstRow = y * rowStride;
    for (let x = 0; x < rowStride; x++) {
      const rawByte = filtered[srcRow + x]!;
      const left = x >= 4 ? rgba[dstRow + x - 4]! : 0;
      const up = y > 0 ? rgba[(y - 1) * rowStride + x]! : 0;
      if (filterType === 0) rgba[dstRow + x] = rawByte;
      else if (filterType === 1) rgba[dstRow + x] = (rawByte + left) & 0xff;
      else if (filterType === 2) rgba[dstRow + x] = (rawByte + up) & 0xff;
      else throw new MermaidError("E_IO", `Unsupported PNG filter type ${filterType}`);
    }
  }

  return { width, height, rgba };
}
