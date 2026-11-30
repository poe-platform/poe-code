import type { ImageMetadata } from "../ast.js";
import { parseExifBuffer } from "./exif.js";
import type { MetadataRead } from "./exif-metadata.js";

type Steps<T> = Generator<MetadataRead, T, Uint8Array>;
interface Box { start: number; end: number; type: string }

function* uint(position: number, length: number): Steps<number> {
  if (!length) return 0;
  const bytes = yield { position, length };
  let value = 0;
  for (const byte of bytes) value = value * 256 + byte;
  return value;
}
function* boxAt(position: number, end: number): Steps<Box | undefined> {
  if (position + 8 > end) return;
  const header = yield { position, length: 8 };
  let size = new DataView(header.buffer, header.byteOffset, 8).getUint32(0);
  let start = position + 8;
  if (size === 1) {
    if (start + 8 > end) return;
    size = yield* uint(start, 8);
    start += 8;
  } else if (size === 0) size = end - position;
  if (!Number.isSafeInteger(size) || position + size < start || position + size > end) return;
  return { start, end: position + size, type: String.fromCharCode(...header.subarray(4)) };
}

function* describes(refs: Box | undefined, id: number, primary: number | undefined): Steps<boolean> {
  if (!refs || primary === undefined || refs.start + 4 > refs.end) return false;
  const version = yield* uint(refs.start, 1);
  if (version > 1) return false;
  const size = version === 0 ? 2 : 4;
  for (let p = refs.start + 4; p < refs.end;) {
    const box = yield* boxAt(p, refs.end);
    if (!box) break;
    p = box.end;
    if (box.type !== "cdsc" || box.start + size + 2 > box.end) continue;
    if ((yield* uint(box.start, size)) !== id) continue;
    const count = yield* uint(box.start + size, 2);
    if (box.start + size + 2 + count * size > box.end) continue;
    for (let i = 0; i < count; i++)
      if ((yield* uint(box.start + size + 2 + i * size, size)) === primary) return true;
  }
  return false;
}

function* itemBytes(location: Box, data: Box | undefined, id: number, sourceSize: number): Steps<Uint8Array | undefined> {
  if (location.start + 8 > location.end) return;
  const header = yield { position: location.start, length: 6 };
  const version = header[0]!;
  if (version > 2) return;
  const offsetSize = header[4]! >>> 4, lengthSize = header[4]! & 15,
    baseSize = header[5]! >>> 4, indexSize = version === 0 ? 0 : header[5]! & 15,
    idSize = version < 2 ? 2 : 4;
  if ([offsetSize, lengthSize, baseSize, indexSize].some(size => size > 8)) return;
  if (location.start + 6 + idSize > location.end) return;
  const count = yield* uint(location.start + 6, idSize);
  let p = location.start + 6 + idSize;
  for (let i = 0; i < count; i++) {
    if (p + idSize + (version ? 2 : 0) + 2 + baseSize + 2 > location.end) return;
    const itemId = yield* uint(p, idSize);
    p += idSize;
    const method = version ? (yield* uint(p, 2)) & 15 : 0;
    if (version) p += 2;
    const reference = yield* uint(p, 2);
    p += 2;
    const base = yield* uint(p, baseSize);
    p += baseSize;
    const extentCount = yield* uint(p, 2);
    p += 2;
    const entrySize = indexSize + offsetSize + lengthSize;
    if (p + extentCount * entrySize > location.end) return;
    if (itemId !== id) { p += extentCount * entrySize; continue; }
    if (reference !== 0 || method > 1 || (method === 1 && !data)) return;
    const origin = method === 1 ? data!.start : 0, end = method === 1 ? data!.end : sourceSize;
    // Validate every extent and its total before allocating or reading a profile.
    let total = 0;
    for (let e = 0; e < extentCount; e++) {
      const entry = p + e * entrySize + indexSize,
        offset = origin + base + (yield* uint(entry, offsetSize)),
        length = yield* uint(entry + offsetSize, lengthSize);
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || length <= 0 || offset + length > end) return;
      total += length;
      if (total > 16 * 1024 * 1024) throw new Error("HEIF metadata item exceeds 16 MiB");
    }
    if (!total) return;
    const result = new Uint8Array(total);
    let written = 0;
    for (let e = 0; e < extentCount; e++) {
      const entry = p + e * entrySize + indexSize,
        offset = origin + base + (yield* uint(entry, offsetSize)),
        length = yield* uint(entry + offsetSize, lengthSize);
      for (let chunk = 0; chunk < length; chunk += 4096) {
        const bytes = yield { position: offset + chunk, length: Math.min(4096, length - chunk) };
        result.set(bytes, written);
        written += bytes.length;
      }
    }
    return result;
  }
}

/** Shared buffered/stored metadata item parsing; pixels are never requested. */
export function* heifMetadataItemSteps(size: number): Steps<Partial<ImageMetadata>> {
  const result: { exif?: Uint8Array; xmp?: Uint8Array; compression?: "hevc" | "av1"; density?: number; orientation?: number } = {};
  for (let p = 0; p < size;) {
    const meta = yield* boxAt(p, size);
    if (!meta) break;
    p = meta.end;
    if (meta.type !== "meta" || meta.start + 4 > meta.end) continue;
    let primary: number | undefined, info: Box | undefined, location: Box | undefined,
      refs: Box | undefined, data: Box | undefined;
    for (let q = meta.start + 4; q < meta.end;) {
      const box = yield* boxAt(q, meta.end);
      if (!box) break;
      q = box.end;
      if (box.type === "iinf") info = box;
      else if (box.type === "iloc") location = box;
      else if (box.type === "iref") refs = box;
      else if (box.type === "idat") data = box;
      else if (box.type === "pitm" && box.start + 6 <= box.end) {
        const width = (yield* uint(box.start, 1)) === 0 ? 2 : 4;
        if (box.start + 4 + width <= box.end) primary = yield* uint(box.start + 4, width);
      }
    }
    if (!info || info.start + 6 > info.end) continue;
    const version = yield* uint(info.start, 1);
    for (let q = info.start + (version === 0 ? 6 : 8); q < info.end;) {
      const item = yield* boxAt(q, info.end);
      if (!item) break;
      q = item.end;
      if (item.type !== "infe" || item.start + 12 > item.end) continue;
      const version = yield* uint(item.start, 1);
      if (version !== 2 && version !== 3) continue;
      const idSize = version === 2 ? 2 : 4, typeStart = item.start + 6 + idSize;
      if (typeStart + 4 > item.end) continue;
      const id = yield* uint(item.start + 4, idSize);
      const type = String.fromCharCode(...(yield { position: typeStart, length: 4 }));
      if (type === "av01") result.compression = "av1";
      else if (type === "hvc1") result.compression = "hevc";
      if ((type !== "Exif" && type !== "mime") || !location || !(yield* describes(refs, id, primary))) continue;
      if ((yield* uint(typeStart - 2, 2)) !== 0) continue; // Protected items are not plain metadata.
      if (type === "mime") {
        let nameEnd = typeStart + 4;
        while (nameEnd < item.end && (yield* uint(nameEnd, 1)) !== 0) nameEnd++;
        const mime = "application/rdf+xml\0";
        if (nameEnd + 1 + mime.length > item.end) continue;
        const contentType = yield { position: nameEnd + 1, length: mime.length };
        if (String.fromCharCode(...contentType) !== mime) continue;
        const encoding = nameEnd + 1 + mime.length;
        if (encoding < item.end && (yield* uint(encoding, 1)) !== 0) continue;
      }
      const bytes = yield* itemBytes(location, data, id, size);
      if (!bytes) continue;
      if (type === "mime") result.xmp = bytes;
      else if (bytes.length >= 4) {
        const start = 4 + new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
        if (start + 8 > bytes.length) continue;
        const exif = bytes.subarray(start), view = new DataView(exif.buffer, exif.byteOffset, exif.byteLength);
        const little = exif[0] === 73 && exif[1] === 73;
        if ((!little && !(exif[0] === 77 && exif[1] === 77)) || view.getUint16(2, little) !== 42) continue;
        const directory = view.getUint32(4, little);
        if (directory < 8 || directory + 2 > exif.length) continue;
        result.exif = exif;
        Object.assign(result, parseExifBuffer(exif));
      }
    }
  }
  return result;
}
