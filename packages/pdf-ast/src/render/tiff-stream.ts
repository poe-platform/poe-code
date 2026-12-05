import { createByteCodec } from "@poe-code/compression";
import { readBytes } from "@poe-code/safe-fs/contracts";
import { encodeJpegChunks } from "./jpeg-stream.js";
import type { TiffCompressionMode } from "./raster.js";

export function createTiffHeader(width: number, height: number, dpi: number | readonly [number, number], compressionTag: number, stripLength: number, dpiY = typeof dpi === "number" ? dpi : dpi[1], grayscale = false, monochrome = false, cmyk = false): Uint8Array {
  grayscale ||= monochrome;
  const samples = cmyk ? 4 : grayscale ? 1 : 3;
  const colorJpeg = compressionTag === 7 && !grayscale;
  const numEntries = colorJpeg ? 13 : 12;
  const ifdOffset = 8;
  const ifdByteLength = 2 + numEntries * 12 + 4;
  const bitsPerSampleOffset = ifdOffset + ifdByteLength;
  const xResOffset = bitsPerSampleOffset + (grayscale ? 0 : samples * 2);
  const yResOffset = xResOffset + 8;
  const stripOffset = yResOffset + 8;

  const out = new Uint8Array(stripOffset);
  const view = new DataView(out.buffer);

  // Little-endian TIFF 6.0 header ('II' + 42 + IFD offset 8)
  out[0] = 0x49;
  out[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);

  view.setUint16(ifdOffset, numEntries, true);
  let pos = ifdOffset + 2;
  const writeEntry = (tag: number, type: number, count: number, valueOrOffset: number) => {
    view.setUint16(pos, tag, true);
    view.setUint16(pos + 2, type, true);
    view.setUint32(pos + 4, count, true);
    if (type === 3 && count === 1) {
      view.setUint16(pos + 8, valueOrOffset, true);
      view.setUint16(pos + 10, 0, true);
    } else {
      view.setUint32(pos + 8, valueOrOffset, true);
    }
    pos += 12;
  };

  writeEntry(256, 4, 1, width); // ImageWidth
  writeEntry(257, 4, 1, height); // ImageLength
  writeEntry(258, 3, samples, monochrome ? 1 : grayscale ? 8 : bitsPerSampleOffset); // BitsPerSample
  writeEntry(259, 3, 1, compressionTag); // Compression
  writeEntry(262, 3, 1, cmyk ? 5 : grayscale ? 1 : colorJpeg ? 6 : 2); // PhotometricInterpretation
  writeEntry(273, 4, 1, stripOffset); // StripOffsets
  writeEntry(277, 3, 1, samples); // SamplesPerPixel
  writeEntry(278, 4, 1, height); // RowsPerStrip
  writeEntry(279, 4, 1, stripLength); // StripByteCounts
  writeEntry(282, 5, 1, xResOffset); // XResolution
  writeEntry(283, 5, 1, yResOffset); // YResolution
  writeEntry(296, 3, 1, 2); // ResolutionUnit = 2 (Inch)
  if (colorJpeg) writeEntry(530, 3, 2, 0x00010001); // YCbCr subsampling 1:1
  view.setUint32(pos, 0, true); // Next IFD offset = 0

  // BitsPerSample [8, 8, 8]
  if (!grayscale) {
    for (let i = 0; i < samples; i++) view.setUint16(bitsPerSampleOffset + 2 * i, 8, true);
  }

  // XResolution & YResolution rationals
  const xDpi = typeof dpi === "number" ? dpi : dpi[0];
  for (const [offset, value] of [[xResOffset, xDpi], [yResOffset, dpiY]] as const) {
    const resolution = Math.min(0xffffffff, Math.max(1, value));
    const denominator = Number.isInteger(resolution) ? 1 : Math.min(65536, Math.floor(0xffffffff / resolution));
    view.setUint32(offset, Math.round(resolution * denominator), true);
    view.setUint32(offset + 4, denominator, true);
  }

  return out;
}

export function *encodePackBitsRowSteps(row: Uint8Array): Generator<void, number[], void> {
  let work = 0;
  const out: number[] = [];
  let i = 0;
  while (i < row.length) {
    if (++work % 16384 === 0) yield;
    let runLen = 1;
    while (i + runLen < row.length && runLen < 128 && row[i + runLen] === row[i]) {
    if (++work % 16384 === 0) yield;
      runLen++;
    }
    if (runLen >= 2) {
      out.push((257 - runLen) & 0xff, row[i]!);
      i += runLen;
    } else {
      const litStart = i;
      let litLen = 0;
      while (i < row.length && litLen < 128) {
    if (++work % 16384 === 0) yield;
        if (i + 1 < row.length && row[i + 1] === row[i]) break;
        i++;
        litLen++;
      }
      out.push(litLen - 1);
      for (let k = 0; k < litLen; k++) {
    if (++work % 16384 === 0) yield;
        out.push(row[litStart + k]!);
      }
    }
  }
  return out;
}


async function* sampleRows(width: number, height: number, input: AsyncIterable<Uint8Array>, grayscale: boolean, monochrome: boolean, cmyk: boolean, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  const stride = monochrome ? Math.ceil(width / 8) : width * (cmyk ? 4 : grayscale ? 1 : 3);
  let luma = 0, position = 0; let row = new Uint8Array(stride); const expected = width * height * 4;
  for await (const bytes of readBytes(input, signal)) {
    for (let at = 0; at < bytes.length && position < expected; at++, position++) {
      const channel = position % 4;
      const pixel = Math.floor(position % (width * 4) / 4);
      if (cmyk) row[pixel * 4 + channel] = bytes[at]!;
      else if (monochrome) {
        if (channel === 0 && bytes[at]! >= 128) row[pixel >>> 3]! |= 0x80 >>> (pixel % 8);
      } else if (grayscale && channel < 3) {
        if (channel === 0) luma = 0;
        luma += bytes[at]! * (channel === 0 ? 30 : channel === 1 ? 59 : 11);
        row[pixel] = Math.round(luma / 100);
      } else if (channel < 3) row[pixel * 3 + channel] = bytes[at]!;
      if ((position + 1) % (width * 4) === 0) { yield row; row = new Uint8Array(stride); }
      if (position % 65536 === 65535) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
    }
  }
  while (position < expected) {
    const take = Math.min(expected - position, width * 4 - position % (width * 4)); position += take;
    yield row; row = new Uint8Array(stride);
  }
}

/** TIFF/PDF early-change LZW with at most 3837 numeric prefix transitions. */
async function* lzwChunks(input: AsyncIterable<Uint8Array>, chunkBytes: number, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  const dictionary = new Map<number, number>(); let nextCode = 258, codeSize = 9, prefix: number | undefined;
  let bitBuffer = 0, bitCount = 0, used = 0; let output = new Uint8Array(chunkBytes);
  function* write(code: number): Generator<Uint8Array> {
    bitBuffer = (bitBuffer << codeSize) | code; bitCount += codeSize;
    while (bitCount >= 8) {
      bitCount -= 8; output[used++] = (bitBuffer >>> bitCount) & 255;
      if (used === chunkBytes) { yield output; output = new Uint8Array(chunkBytes); used = 0; }
    }
  }
  yield* write(256);
  for await (const bytes of input) for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    if (prefix === undefined) { prefix = byte; continue; }
    const key = prefix * 256 + byte; const found = dictionary.get(key);
    if (found !== undefined) prefix = found;
    else {
      yield* write(prefix); dictionary.set(key, nextCode++);
      if (nextCode === 512 || nextCode === 1024 || nextCode === 2048) codeSize++;
      else if (nextCode >= 4095) { yield* write(256); dictionary.clear(); nextCode = 258; codeSize = 9; }
      prefix = byte;
    }
    if (i % 16384 === 16383) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
  }
  if (prefix !== undefined) yield* write(prefix);
  // Reading the final phrase adds one more entry to the decoder's dictionary.
  if (nextCode === 511 || nextCode === 1023 || nextCode === 2047) codeSize++;
  yield* write(257);
  if (bitCount > 0) output[used++] = (bitBuffer << (8 - bitCount)) & 255;
  if (used) yield output.slice(0, used);
}

/** Pure strip encoding; callers admit row/codec state and own output staging. */
export async function* encodeTiffStripChunks(width: number, height: number, input: AsyncIterable<Uint8Array>, compression: TiffCompressionMode,
  chunkBytes: number, signal?: AbortSignal, grayscale = false, monochrome = false, cmyk = false): AsyncGenerator<Uint8Array> {
  if (compression === "jpeg") { yield* encodeJpegChunks(width, height, input, { chunkBytes, grayscale, ...(signal ? { signal } : {}) }); return; }
  const rows = sampleRows(width, height, input, grayscale, monochrome, cmyk, signal);
  if (compression === "lzw") { yield* lzwChunks(rows, chunkBytes, signal); return; }
  const codec = compression === "deflate" ? createByteCodec({ direction: "encode", format: "zlib", chunkSize: chunkBytes }) : undefined;
  try {
    for await (const row of rows) {
      signal?.throwIfAborted();
      if (compression === "packbits") {
        const steps = encodePackBitsRowSteps(row); let step = steps.next();
        while (!step.done) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); step = steps.next(); }
        for (let at = 0; at < step.value.length; at += chunkBytes) yield Uint8Array.from(step.value.slice(at, at + chunkBytes));
      } else for (let at = 0; at < row.length; at += chunkBytes) {
        const bytes = row.subarray(at, at + chunkBytes);
        if (codec) { for (const compressed of codec.push(bytes)) yield compressed; }
        else yield bytes.slice();
      }
    }
    if (codec) for (const bytes of codec.push(new Uint8Array(), true)) yield bytes;
  } finally { codec?.close(); }
}
