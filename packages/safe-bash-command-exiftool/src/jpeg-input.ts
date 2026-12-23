import { openFuseFile, type FuseFileSystem, type ResolvedFusePath } from "@poe-code/safe-fs/core";
import type { Resources } from "./resources.js";
import { canonVrdSize } from "./canon-vrd.js";
import { fotoStationSize } from "./jpeg-app.js";

/** Read JPEG headers, terminal EOI and supported trailers without image pixels. */
export async function readJpegMetadata(fs: FuseFileSystem, path: string, resolved: ResolvedFusePath, resources: Resources, canonVrd = false): Promise<Uint8Array> {
  const size = Number(resolved.attr.size);
  const file = await openFuseFile(fs, path, { flag: "r", resolved, signal: resources.signal });
  try {
    const read = async (offset: number, length: number): Promise<Uint8Array> => {
      if (offset < 0 || length > size - offset) throw new Error("Truncated JPEG segment");
      resources.admit("work", length * 20 + 64);
      resources.admit("decoded", length * 2);
      resources.admit("retained", length * 32 + 256);
      const bytes = new Uint8Array(length);
      let position = 0;
      while (position < length) {
        resources.admit("work", 1);
        const chunk = await fs.read(file.ino, file.fh, BigInt(offset + position), length - position, { signal: resources.signal });
        if (!chunk.length || chunk.length > length - position) throw new Error("Truncated JPEG segment");
        bytes.set(chunk, position);
        position += chunk.length;
      }
      return bytes;
    };
    const signature = await read(0, 2);
    const chunks = [signature];
    let position = 2;
    let imageEnd = size;
    const jpeg = signature[0] === 255 && signature[1] === 216;
    const terminal = jpeg ? await read(size - 2, 2) : undefined;
    let eoi = terminal;
    if (eoi?.[0] === 0xc3 && eoi[1] === 0xd4) {
      while (imageEnd >= 12) {
        const footer = await read(imageEnd - 10, 10);
        const length = fotoStationSize(footer, imageEnd - 2);
        if (!length) break;
        imageEnd -= length;
      }
      if (imageEnd !== size) eoi = await read(imageEnd - 2, 2);
    }
    if (canonVrd && eoi?.[0] === 255 && eoi[1] === 217 && imageEnd >= 94) {
      const length = canonVrdSize(await read(imageEnd - 64, 64), imageEnd - 2);
      if (length) {
        imageEnd -= length;
        eoi = await read(imageEnd - 2, 2);
      }
    }
    // Preserve the full parser for other trailers or malformed termination.
    if (!eoi || eoi[0] !== 255 || eoi[1] !== 217) {
      const end = terminal ? size - 2 : size;
      while (position < end) {
        const length = Math.min(65536, end - position);
        chunks.push(await read(position, length));
        position += length;
      }
      if (terminal) chunks.push(terminal);
      position = size;
    } else {
      while (position < imageEnd) {
        const marker = position === imageEnd - 2 ? eoi : await read(position, 2);
        chunks.push(marker);
        position += 2;
        if (marker[0] !== 255 || marker[1] === 0) throw new Error("Invalid JPEG marker");
        let code = marker[1]!;
        while (code === 255) {
          const fill = await read(position++, 1);
          chunks.push(fill);
          code = fill[0]!;
        }
        if (code === 0) throw new Error("Invalid JPEG marker");
        if (code === 217) break;
        if (code === 1 || code >= 208 && code <= 215) continue;
        const lengthBytes = await read(position, 2);
        chunks.push(lengthBytes);
        const length = lengthBytes[0]! * 256 + lengthBytes[1]!;
        if (length < 2 || length > imageEnd - position) throw new Error("Truncated JPEG segment");
        chunks.push(await read(position + 2, length - 2));
        position += length;
        if (code === 218) {
          chunks.push(eoi);
          position += 2;
          break;
        }
      }
      if (imageEnd < size) {
        chunks.push(await read(imageEnd, size - imageEnd));
        position += size - imageEnd;
      }
    }
    resources.admit("retained", position);
    resources.admit("work", position);
    const bytes = new Uint8Array(position);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return bytes;
  } finally { await file.release(); }
}
