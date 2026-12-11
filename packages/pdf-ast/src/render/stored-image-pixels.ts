import type { PdfStoredPixels } from "../ast.js";

/** Expand only the requested RGBA range; packed source pixels remain caller-owned. */
export async function readStoredImagePixels(source: PdfStoredPixels, offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted();
  if (!source.palette) return source.storage.read(source.position + offset, length, signal ? { signal } : undefined);
  const start = Math.floor(offset / 32), end = Math.ceil((offset + length) / 32);
  const packed = await source.storage.read(source.position + start, end - start, signal ? { signal } : undefined);
  signal?.throwIfAborted();
  if (packed.length !== end - start) throw new Error("Truncated retained PDF pixels");
  const output = new Uint8Array(length);
  for (let at = 0; at < length; at++) {
    const byte = offset + at, pixel = Math.floor(byte / 4);
    const color = source.palette[(packed[Math.floor(pixel / 8) - start]! >>> (7 - pixel % 8)) & 1]!;
    output[at] = (color >>> (24 - byte % 4 * 8)) & 255;
  }
  return output;
}
