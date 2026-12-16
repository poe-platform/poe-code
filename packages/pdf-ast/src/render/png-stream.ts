import { encodeFlate } from "../cos/filters.js";
import { createByteCodec } from "@poe-code/compression";
import { readBytes } from "@poe-code/safe-fs/contracts";
import { PdfError } from "../errors.js";
import { crc32 } from "safe-bash-checksum-engine/crc32";

/** Named, zlib-compressed ICC payload, before IDAT as required by PNG. */
export function pngIccChunk(profile: Uint8Array): Uint8Array {
  const compressed = encodeFlate(profile);
  const chunk = new Uint8Array(compressed.length + 17);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, compressed.length + 5);
  chunk.set([105, 67, 67, 80, 73, 67, 67, 0, 0], 4);
  chunk.set(compressed, 13);
  view.setUint32(chunk.length - 4, crc32(chunk.subarray(4, chunk.length - 4)));
  return chunk;
}

/** PNG stores physical resolution as integer pixels per metre. */
export function pngResolutionChunk(dpi: number, dpiY = dpi): Uint8Array {
  const chunk = new Uint8Array(21);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, 9);
  chunk.set([112, 72, 89, 115], 4);
  view.setUint32(8, Math.min(0xffffffff, dpi / 0.0254));
  view.setUint32(12, Math.min(0xffffffff, dpiY / 0.0254));
  chunk[16] = 1;
  view.setUint32(17, crc32(chunk.subarray(4, 17)));
  return chunk;
}

/** Pack one bounded run outside the resumable input/output traversal. */
function packRgb(bytes: Uint8Array, at: number, buffer: Uint8Array, used: number, pixels: number): void {
  for (const end = at + pixels * 4; at < end; at += 4) {
    buffer[used++] = bytes[at]!; buffer[used++] = bytes[at + 1]!; buffer[used++] = bytes[at + 2]!;
  }
}

/** Filesystem-independent scanline conversion and DEFLATE; at most one raw
 * chunk and the shared codec's bounded state are retained. */
export async function* deflatePngPixels(width: number, height: number, input: AsyncIterable<Uint8Array>, opaque: boolean,
  chunkBytes: number, signal?: AbortSignal, colorMode: "rgb" | "gray" | "mono" = "rgb"): AsyncGenerator<Uint8Array, void, void> {
  const expected = width * height * 4;
  async function* scanlines(): AsyncGenerator<Uint8Array> {
    let position = 0; let used = 0; const buffer = new Uint8Array(chunkBytes); let work = 0;
    const append = (value: number): Uint8Array | undefined => {
      buffer[used++] = value;
      if (used !== buffer.length) return undefined;
      used = 0; return buffer;
    };
    let packed = 0;
    const sample = (value: number): Uint8Array | undefined => {
      if (!opaque || colorMode === "rgb") return !opaque || position % 4 !== 3 ? append(value) : undefined;
      if (position % 4 !== 0) return undefined;
      if (colorMode === "gray") return append(value);
      const x = (position / 4) % width;
      packed |= (value >= 128 ? 1 : 0) << (7 - (x & 7));
      if ((x & 7) !== 7 && x !== width - 1) return undefined;
      const chunk = append(packed); packed = 0; return chunk;
    };
    for await (const bytes of readBytes(input, signal)) {
      for (let at = 0; at < bytes.length && position < expected;) {
        if (position % (width * 4) === 0) { const chunk = append(0); if (chunk) yield chunk; }
        // Copy complete RGB pixels without dispatching one append per channel.
        // Partial input/output pixels keep the same byte-wise boundary path.
        const pixels = opaque && colorMode === "rgb" && position % 4 === 0
          ? Math.min(Math.floor((bytes.length - at) / 4), Math.floor((buffer.length - used) / 3), width - position / 4 % width)
          : 0;
        if (pixels) {
          packRgb(bytes, at, buffer, used, pixels);
          at += pixels * 4; used += pixels * 3; position += pixels * 4;
          if (used === buffer.length) { yield buffer; used = 0; }
        } else {
          const chunk = sample(bytes[at++]!); position++; if (chunk) yield chunk;
        }
      }
      if (++work % 64 === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
    }
    while (position < expected) {
      if (position % (width * 4) === 0) { const chunk = append(0); if (chunk) yield chunk; }
      { const chunk = sample(0); if (chunk) yield chunk; }
      position++;
      if (position % (chunkBytes * 64) === 0) { await new Promise<void>(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
    }
    if (used) yield buffer.subarray(0, used);
  }
  const codec = createByteCodec({ direction: "encode", format: "zlib", chunkSize: chunkBytes });
  try {
    // Drain each push before resuming scanlines and reusing its borrowed scratch.
    for await (const bytes of scanlines()) {
      signal?.throwIfAborted();
      for (const chunk of codec.push(bytes)) { signal?.throwIfAborted(); yield chunk; }
    }
    for (const chunk of codec.push(new Uint8Array(), true)) { signal?.throwIfAborted(); yield chunk; }
  } finally { codec.close(); }
}

/** Frame one known-length IDAT stream, preserving the buffered PNG layout. */
export async function* framePngChunks(width: number, height: number, opaque: boolean, length: number,
  compressed: AsyncIterable<Uint8Array>, chunkBytes: number, signal?: AbortSignal, dpi?: number, dpiY = dpi, colorMode: "rgb" | "gray" | "mono" = "rgb", profileChunk?: Uint8Array): AsyncGenerator<Uint8Array, void, void> {
  if (!Number.isSafeInteger(length) || length < 0 || length > 0xffffffff) throw new PdfError("E_LIMIT", "PNG IDAT length limit exceeded");
  const header = new Uint8Array(33); header.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(header.buffer); view.setUint32(8, 13); header.set([73, 72, 68, 82], 12);
  view.setUint32(16, width); view.setUint32(20, height); header[24] = opaque && colorMode === "mono" ? 1 : 8; header[25] = opaque ? (colorMode === "rgb" ? 2 : 0) : 6;
  view.setUint32(29, crc32(header.subarray(12, 29)));
  const idat = new Uint8Array(8); new DataView(idat.buffer).setUint32(0, length); idat.set([73, 68, 65, 84], 4);
  for (const part of [header, ...(profileChunk ? [profileChunk] : []), ...(dpi === undefined ? [] : [pngResolutionChunk(dpi, dpiY)]), idat]) for (let at = 0; at < part.length; at += chunkBytes) { signal?.throwIfAborted(); yield part.slice(at, at + chunkBytes); }
  let crc = crc32(idat.subarray(4)); let read = 0;
  for await (const bytes of readBytes(compressed, signal)) {
    if (bytes.length > length - read) throw new PdfError("E_PARSE", "PNG compressed length mismatch");
    for (let at = 0; at < bytes.length; at += chunkBytes) {
      signal?.throwIfAborted(); const chunk = bytes.slice(at, at + chunkBytes); crc = crc32(chunk, crc); yield chunk;
    }
    read += bytes.length;
  }
  if (read !== length) throw new PdfError("E_PARSE", "PNG compressed length mismatch");
  const end = new Uint8Array(16); new DataView(end.buffer).setUint32(0, crc);
  end.set([73, 69, 78, 68, 174, 66, 96, 130], 8);
  for (let at = 0; at < end.length; at += chunkBytes) { signal?.throwIfAborted(); yield end.slice(at, at + chunkBytes); }
}
