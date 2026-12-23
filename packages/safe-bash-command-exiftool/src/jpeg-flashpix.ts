import type { AddJpegTag } from "./jpeg-exif.js";
import { flashPixTags } from "./jpeg-tags.js";
import type { Resources } from "./resources.js";

interface Chunk { bytes: Uint8Array; offset: number; start: number }
interface Stream { size: number; summary: boolean; length: number; chunks: Chunk[] }

/** APP2 FPXR streams only; this does not parse compound FPX files. */
export function readFlashPix(parts: readonly { marker: number; start: number; payload: Uint8Array }[], resources: Resources, add: AddJpegTag): void {
  let streams: Stream[] = [];
  for (const part of parts) {
    resources.admit("work", 1);
    const bytes = part.payload;
    if (part.marker !== 226 || bytes[0] !== 70 || bytes[1] !== 80 || bytes[2] !== 88 || bytes[3] !== 82 || bytes[4] !== 0) continue;
    if (bytes.length < 9) throw new Error("Truncated FPXR header");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    if (bytes[5] !== 0) continue;
    if (bytes[6] === 1) {
      const count = view.getUint16(7);
      if (count > (bytes.length - 9) / 9) throw new Error("Truncated FPXR contents list");
      resources.admit("retained", count * 128);
      streams = [];
      let cursor = 9;
      for (let index = 0; index < count; index++) {
        resources.admit("work", 8);
        if (cursor > bytes.length - 9) throw new Error("Truncated FPXR contents entry");
        const size = view.getUint32(cursor);
        cursor += 5;
        const start = cursor;
        if (view.getUint16(cursor, true) !== 47) throw new Error("Invalid FPXR stream path");
        while (cursor <= bytes.length - 2 && view.getUint16(cursor, true) !== 0) {
          resources.admit("work", 2);
          cursor += 2;
        }
        if (cursor > bytes.length - 2) throw new Error("Unterminated FPXR stream path");
        resources.admit("decoded", cursor - start);
        resources.admit("retained", (cursor - start) * 2);
        const path = new TextDecoder("utf-16le").decode(bytes.subarray(start, cursor));
        cursor += 2;
        if (size === 0xffffffff) cursor += 16;
        if (cursor > bytes.length) throw new Error("Truncated FPXR storage class");
        streams.push({ size, summary: size !== 0xffffffff && path.slice(path.lastIndexOf("/") + 1) === "\u0005SummaryInformation", length: 0, chunks: [] });
      }
    } else if (bytes[6] === 2) {
      if (bytes.length < 13) throw new Error("Truncated FPXR stream header");
      const stream = streams[view.getUint16(7)];
      if (!stream?.summary) continue;
      const offset = view.getUint32(9), overlap = stream.length - offset;
      if (overlap < 0 || overlap > bytes.length - 13) throw new Error("Invalid FPXR stream offset");
      const length = Math.min(bytes.length - 13 - overlap, stream.size - stream.length);
      if (length) {
        resources.admit("work", length);
        resources.admit("retained", 128);
        stream.chunks.push({ bytes: bytes.subarray(13 + overlap, 13 + overlap + length), offset: part.start + 17 + overlap, start: stream.length });
        stream.length += length;
      }
      if (stream.length === stream.size) {
        resources.admit("work", stream.size);
        resources.admit("retained", stream.size);
        const data = new Uint8Array(stream.size);
        for (const chunk of stream.chunks) {
          resources.admit("work", 1);
          data.set(chunk.bytes, chunk.start);
        }
        readSummary(data, stream.chunks, resources, add);
        stream.summary = false;
        stream.chunks = [];
      }
    }
  }
  for (const stream of streams) {
    resources.admit("work", 1);
    if (stream.summary && stream.length) throw new Error("Truncated FPXR SummaryInformation stream");
  }
}

function readSummary(bytes: Uint8Array, chunks: readonly Chunk[], resources: Resources, add: AddJpegTag): void {
  if (bytes.length < 48 || bytes[0] !== 0xfe || bytes[1] !== 0xff) throw new Error("Invalid FPXR property set header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const sections = view.getUint32(24, true);
  if (sections > (bytes.length - 28) / 20) throw new Error("Truncated FPXR section table");
  for (let section = 0; section < sections; section++) {
    resources.admit("work", 20);
    const entry = 28 + section * 20;
    // SummaryInformation FMTID, in Windows GUID byte order.
    if (view.getUint32(entry, true) !== 0xf29f85e0 || view.getUint32(entry + 4, true) !== 0x10684ff9
      || view.getUint32(entry + 8) !== 0xab910800 || view.getUint32(entry + 12) !== 0x2b27b3d9) continue;
    const start = view.getUint32(entry + 16, true);
    if (start < 28 + sections * 20 || start > bytes.length - 8) throw new Error("Invalid FPXR section offset");
    const size = view.getUint32(start, true), count = view.getUint32(start + 4, true);
    if (size < 8 || size > bytes.length - start || count > (size - 8) / 8) throw new Error("Invalid FPXR property table");
    const end = start + size;
    let codePage = 1252;
    // Validate offsets and find CodePage before decoding any strings.
    for (let index = 0; index < count; index++) {
      resources.admit("work", 8);
      const property = start + 8 + index * 8, offset = view.getUint32(property + 4, true);
      if (offset < 8 + count * 8 || offset > size - 4) throw new Error("Invalid FPXR property offset");
      if (view.getUint32(property, true) === 1) {
        if (view.getUint32(start + offset, true) !== 2 || offset > size - 6) throw new Error("Invalid FPXR CodePage");
        codePage = view.getUint16(start + offset + 4, true);
      }
    }
    for (let index = 0; index < count; index++) {
      resources.admit("work", 16);
      const property = start + 8 + index * 8, id = view.getUint32(property, true), name = flashPixTags[id];
      if (!name) continue;
      const offset = start + view.getUint32(property + 4, true), type = view.getUint32(offset, true);
      let value: string;
      if (type === 2 || type === 3) {
        if (offset + (type === 2 ? 6 : 8) > end) throw new Error("Truncated FPXR integer");
        resources.admit("decoded", 24);
        resources.admit("retained", 24);
        value = String(id === 1 ? codePage : type === 2 ? view.getInt16(offset + 4, true) : view.getInt32(offset + 4, true));
      } else if (type === 30 || type === 31) {
        if (offset + 8 > end) throw new Error("Truncated FPXR string");
        const length = view.getUint32(offset + 4, true) * (type === 31 ? 2 : 1);
        if (length > end - offset - 8) throw new Error("Truncated FPXR string");
        const encoding = type === 31 || codePage === 1200 ? "utf-16le" : codePage === 65001 ? "utf-8"
          : codePage >= 1250 && codePage <= 1258 ? `windows-${codePage}` : undefined;
        if (!encoding) continue;
        resources.admit("work", length);
        resources.admit("decoded", length * 2);
        resources.admit("retained", length * 4);
        value = new TextDecoder(encoding).decode(bytes.subarray(offset + 8, offset + 8 + length));
        const nul = value.indexOf("\0");
        if (nul !== -1) value = value.slice(0, nul);
      } else continue;
      // Find the physical APP2 byte even when a property crosses chunk boundaries.
      let low = 0, high = chunks.length;
      while (low + 1 < high) {
        resources.admit("work", 1);
        const middle = (low + high) >>> 1;
        if (chunks[middle]!.start <= offset) low = middle; else high = middle;
      }
      const chunk = chunks[low]!;
      add(name, value, "FlashPix", chunk.offset + offset - chunk.start,
        id === 1 && codePage === 1252 ? { printValue: "Windows Latin 1 (Western European)" } : undefined);
    }
  }
}
