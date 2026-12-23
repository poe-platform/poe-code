import { crc32 } from "safe-bash-checksum-engine/crc32";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { ImageByteSource, ImageFormat, ImageMetadata } from "@poe-code/image-ast/portable";

export const textTags: Readonly<Record<string, number>> = { description: 270, make: 271, model: 272, artist: 315, copyright: 33432 };
const pngTextKeys: Readonly<Record<string, string>> = { creation: "Creation Time", software: "Software", description: "Description", copyright: "Copyright", artist: "Author" };
const encoder = new TextEncoder();
const limit = 65500;
const legacyKeyword = "safe-bash-sips";
type Range = { position: number; length: number };
type Edit = { start: number; end: number; bytes: Uint8Array };
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function imageDpi(meta: ImageMetadata, axis: "x" | "y"): number {
  const resolution = meta.resolution;
  // Unitless ratios also populate density, so neither value is physical DPI.
  if (resolution?.unit === "unknown") return 72;
  return resolution ? resolution[axis] * (resolution.unit === "meter" ? 0.0254 : resolution.unit === "cm" ? 2.54 : 1) : meta.density ?? 72;
}

export function textProperty(meta: ImageMetadata, key: string): string | undefined {
  const pngKey = pngTextKeys[key];
  const property = meta.properties?.[key === "description" ? "comment" : key === "creation" ? "tiff:timestamp" : `tiff:${key}`] ?? (pngKey ? meta.properties?.[pngKey] : undefined);
  if (property !== undefined) return property;
  const raw = meta.exif, tag = key === "creation" ? 306 : key === "software" ? 305 : textTags[key];
  if (!raw || !tag || raw.length < 8) return undefined;
  const little = raw[0] === 73 && raw[1] === 73;
  if (!little && !(raw[0] === 77 && raw[1] === 77)) return undefined;
  const data = view(raw);
  if (data.getUint16(2, little) !== 42) return undefined;
  const offset = data.getUint32(4, little);
  if (offset < 8 || offset + 2 > raw.length) return undefined;
  const count = data.getUint16(offset, little);
  for (let index = 0; index < count; index++) {
    const entry = offset + 2 + index * 12;
    if (entry + 12 > raw.length) break;
    if (data.getUint16(entry, little) !== tag || data.getUint16(entry + 2, little) !== 2) continue;
    const length = data.getUint32(entry + 4, little), start = length <= 4 ? entry + 8 : data.getUint32(entry + 8, little);
    if (!length || start + length > raw.length) return undefined;
    const bytes = raw.subarray(start, start + length), end = bytes.indexOf(0);
    return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end));
  }
  return undefined;
}

/** Relocate IFD0 only: existing EXIF, GPS and thumbnail offsets remain valid. */
function directory(header: Uint8Array, table: Uint8Array, at: number, properties: ReadonlyMap<string, string | null>, meta: ImageMetadata, values: Map<number, Uint8Array>): Uint8Array {
  const little = header[0] === 73, source = view(table), entries = new Map<number, Uint8Array>();
  for (let offset = 2; offset < table.length - 4; offset += 12) entries.set(source.getUint16(offset, little), table.slice(offset, offset + 12));
  for (const [key, value] of properties) {
    const tag = textTags[key];
    if (tag === undefined) continue;
    entries.delete(tag); values.delete(tag);
    if (value === null) continue;
    if (value.length > limit) throw new Error("sips metadata byte limit exceeded");
    if (value.includes("\0")) throw new Error("Invalid sips metadata value");
    const bytes = encoder.encode(value + "\0");
    if (bytes.length > limit) throw new Error("sips metadata byte limit exceeded");
    const entry = new Uint8Array(12), data = view(entry);
    data.setUint16(0, tag, little); data.setUint16(2, 2, little); data.setUint32(4, bytes.length, little);
    entries.set(tag, entry); values.set(tag, bytes);
  }
  if (properties.has("dpiWidth") || properties.has("dpiHeight")) {
    for (const [key, tag, axis] of [["dpiWidth", 282, "x"], ["dpiHeight", 283, "y"]] as const) {
      const value = properties.has(key) ? properties.get(key) === null ? 72 : Number(properties.get(key)) : imageDpi(meta, axis);
      if (!(value > 0 && value <= 429496.7295)) throw new Error("Invalid sips resolution");
      const entry = new Uint8Array(12), data = view(entry), ratio = new Uint8Array(8);
      data.setUint16(0, tag, little); data.setUint16(2, 5, little); data.setUint32(4, 1, little);
      view(ratio).setUint32(0, Math.round(value * 10000), little); view(ratio).setUint32(4, 10000, little);
      entries.set(tag, entry); values.set(tag, ratio);
    }
    const unit = new Uint8Array(12), data = view(unit);
    data.setUint16(0, 296, little); data.setUint16(2, 3, little); data.setUint32(4, 1, little); data.setUint16(8, 2, little);
    entries.set(296, unit);
  }
  let size = 2 + entries.size * 12 + 4;
  for (const bytes of values.values()) if (bytes.length > 4) size += bytes.length + bytes.length % 2;
  if (size > limit || at + size > 0xffffffff) throw new Error("sips metadata byte limit exceeded");
  const result = new Uint8Array(size), data = view(result);
  data.setUint16(0, entries.size, little);
  let offset = 2, tail = 2 + entries.size * 12 + 4;
  for (const [tag, entry] of [...entries].sort(([a], [b]) => a - b)) {
    const bytes = values.get(tag);
    if (bytes) {
      if (bytes.length <= 4) entry.set(bytes, 8);
      else { view(entry).setUint32(8, at + tail, little); result.set(bytes, tail); tail += bytes.length + bytes.length % 2; }
    }
    result.set(entry, offset); offset += 12;
  }
  data.setUint32(offset, source.getUint32(table.length - 4, little), little);
  return result;
}

function exif(properties: ReadonlyMap<string, string | null>, meta: ImageMetadata): Uint8Array {
  const raw = meta.exif ?? Uint8Array.of(73, 73, 42, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  if (raw.length > limit || raw.length < 8) throw new Error("Invalid EXIF metadata");
  const data = view(raw), little = raw[0] === 73;
  if ((!little && raw[0] !== 77) || raw[1] !== raw[0] || data.getUint16(2, little) !== 42) throw new Error("Invalid EXIF metadata");
  const start = data.getUint32(4, little);
  if (start < 8 || start + 2 > raw.length) throw new Error("Invalid EXIF directory");
  const end = start + 2 + data.getUint16(start, little) * 12 + 4;
  if (end > raw.length) throw new Error("Truncated EXIF directory");
  // Rebuild IFD0 and its editable values, keeping opaque metadata at its original
  // offsets. Protect shared values, child directories and thumbnail bytes before
  // reclaiming space so replacing one property cannot damage another reader.
  const reclaim = new Uint8Array(raw.length), protectedBytes = new Uint8Array(raw.length);
  protectedBytes.fill(1, 0, 8);
  const values = new Map<number, Uint8Array>();
  const widths: Readonly<Record<number, number>> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 };
  const pending = [start], visited = new Set<number>();
  const protect = (position: number, length: number) => {
    checkedRange(raw.length, { position, length });
    protectedBytes.fill(1, position, position + length);
  };
  while (pending.length) {
    const position = pending.pop()!;
    if (!position || visited.has(position)) continue;
    visited.add(position);
    if (position < 8) throw new Error("Invalid EXIF directory");
    checkedRange(raw.length, { position, length: 2 });
    const count = data.getUint16(position, little), end = position + 6 + count * 12;
    checkedRange(raw.length, { position, length: end - position });
    (position === start ? reclaim : protectedBytes).fill(1, position, end);
    let thumbnail = 0, thumbnailLength = 0;
    for (let offset = position + 2; offset < end - 4; offset += 12) {
      const tag = data.getUint16(offset, little), type = data.getUint16(offset + 2, little), count = data.getUint32(offset + 4, little);
      const width = widths[type];
      if (!width) throw new Error("Unsupported EXIF field type");
      const length = count * width, valueStart = length <= 4 ? offset + 8 : data.getUint32(offset + 8, little);
      checkedRange(raw.length, { position: valueStart, length });
      const editable = position === start && (Object.values(textTags).includes(tag) || tag === 282 || tag === 283);
      if (editable) {
        values.set(tag, raw.subarray(valueStart, valueStart + length));
        if (length > 4) {
          reclaim.fill(1, valueStart, valueStart + length);
          if (length % 2 && raw[valueStart + length] === 0) reclaim[valueStart + length] = 1;
        }
      } else if (length > 4) protect(valueStart, length);
      if ([34665, 34853, 40965, 330].includes(tag) && (type === 4 || type === 13)) {
        for (let index = 0; index < count; index++) pending.push(data.getUint32(valueStart + index * 4, little));
      }
      if (tag === 513 && type === 4 && count === 1) thumbnail = data.getUint32(valueStart, little);
      if (tag === 514 && type === 4 && count === 1) thumbnailLength = data.getUint32(valueStart, little);
    }
    if (thumbnailLength) protect(thumbnail, thumbnailLength);
    pending.push(data.getUint32(end - 4, little));
  }
  let retained = raw.length;
  while (retained > 8 && reclaim[retained - 1] && !protectedBytes[retained - 1]) retained--;
  const at = retained + retained % 2, table = directory(raw, raw.subarray(start, end), at, properties, meta, values);
  if (at + table.length > limit) throw new Error("sips metadata byte limit exceeded");
  const result = new Uint8Array(at + table.length);
  for (let offset = 0; offset < retained; offset++) if (!reclaim[offset] || protectedBytes[offset]) result[offset] = raw[offset]!;
  result.set(table, at); view(result).setUint32(4, at, little);
  return result;
}

/** Reuse a trailing, standalone IFD and its editable values without moving pixels.
 * Linked directories and unrecognized storage layouts keep the relocation path.
 */
function* tiffTail(size: number, position: number, table: Uint8Array, little: boolean): Generator<Range, Map<number, Uint8Array> | undefined, Uint8Array> {
  if (position < 8 || size - position > limit || view(table).getUint32(table.length - 4, little)) return;
  const tail = yield { position, length: size - position }, reclaim = new Uint8Array(tail.length);
  reclaim.fill(1, 0, table.length);
  const data = view(table), values = new Map<number, Uint8Array>(), spans = new Map<number, number[]>();
  const widths: Readonly<Record<number, number>> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
  let readBytes = tail.length;
  for (let offset = 2; offset < table.length - 4; offset += 12) {
    const tag = data.getUint16(offset, little), type = data.getUint16(offset + 2, little), count = data.getUint32(offset + 4, little);
    // SubIFD/EXIF/GPS pointers and old JPEG tables can reference other storage.
    if ([330, 34665, 34853, 40965, 519, 520, 521].includes(tag) || !widths[type]) return;
    const length = count * widths[type]!, start = length <= 4 ? position + offset + 8 : data.getUint32(offset + 8, little);
    checkedRange(size, { position: start, length });
    if (length > 4 && start + length > position) {
      if (start < position + table.length || !(Object.values(textTags).includes(tag) || tag === 282 || tag === 283)) return;
      const local = start - position;
      values.set(tag, tail.subarray(local, local + length));
      reclaim.fill(1, local, local + length);
      if (length % 2 && tail[local + length] === 0) reclaim[local + length] = 1;
    }
    if ([273, 279, 324, 325, 513, 514].includes(tag)) {
      if (type !== 3 && type !== 4) return;
      if (length > 4) readBytes += length;
      if (readBytes > limit) return;
      const bytes = length <= 4 ? table.subarray(offset + 8, offset + 8 + length) : yield { position: start, length };
      const source = view(bytes), numbers: number[] = [];
      for (let index = 0; index < count; index++) numbers.push(type === 3 ? source.getUint16(index * 2, little) : source.getUint32(index * 4, little));
      spans.set(tag, numbers);
    }
  }
  for (const [offsets, lengths] of [[273, 279], [324, 325], [513, 514]] as const) {
    const starts = spans.get(offsets), counts = spans.get(lengths);
    if (!starts && !counts) continue;
    if (!starts || !counts || starts.length !== counts.length) return;
    for (let index = 0; index < starts.length; index++) {
      checkedRange(size, { position: starts[index]!, length: counts[index]! });
      if (starts[index]! + counts[index]! > position) return;
    }
  }
  if (reclaim.every(byte => byte === 1)) return values;
}

function chunk(type: string, bytes: Uint8Array, png: boolean): Uint8Array {
  const result = new Uint8Array(bytes.length + (png ? 12 : 8 + bytes.length % 2));
  const data = view(result);
  data.setUint32(png ? 0 : 4, bytes.length, !png); result.set(encoder.encode(type), png ? 4 : 0); result.set(bytes, 8);
  if (png) data.setUint32(result.length - 4, crc32(result.subarray(4, result.length - 4)));
  return result;
}

function* edits(size: number, format: ImageFormat, properties: ReadonlyMap<string, string | null>, meta: ImageMetadata): Generator<Range, Edit[], Uint8Array> {
  if (!properties.size) return [];
  const changes: Edit[] = [], dpi = properties.has("dpiWidth") || properties.has("dpiHeight");
  const x = properties.has("dpiWidth") ? Number(properties.get("dpiWidth") ?? 72) : imageDpi(meta, "x");
  const y = properties.has("dpiHeight") ? Number(properties.get("dpiHeight") ?? 72) : imageDpi(meta, "y");
  if (format === "tiff") {
    const header = yield { position: 0, length: 8 }, data = view(header), little = header[0] === 73;
    if (data.getUint16(2, little) !== 42) throw new Error("sips metadata editing does not support BigTIFF");
    const position = data.getUint32(4, little), count = view(yield { position, length: 2 }).getUint16(0, little), length = 2 + count * 12 + 4;
    if (length > limit) throw new Error("sips metadata byte limit exceeded");
    const table = yield { position, length }, values = yield* tiffTail(size, position, table, little);
    const retained = values ? position : size, at = retained + retained % 2;
    const replacement = directory(header, table, at, properties, meta, values ?? new Map()), pointer = new Uint8Array(4);
    view(pointer).setUint32(0, at, little);
    const tail = new Uint8Array(retained % 2 + replacement.length); tail.set(replacement, retained % 2);
    return [{ start: 4, end: 8, bytes: pointer }, { start: retained, end: size, bytes: tail }];
  }
  if (format === "gif") {
    if ([...properties.keys()].some(key => key !== "description")) throw new Error("sips GIF metadata supports description only");
    const header = yield { position: 0, length: 13 };
    let position = 13 + (header[10]! & 128 ? 3 * 2 ** ((header[10]! & 7) + 1) : 0);
    while (position < size) {
      const start = position, marker = (yield { position, length: 1 })[0]; position++;
      if (marker === 59) break;
      let comment = false;
      if (marker === 33) { comment = (yield { position, length: 1 })[0] === 254; position++; }
      else if (marker === 44) { const descriptor = yield { position, length: 9 }; position += 9 + (descriptor[8]! & 128 ? 3 * 2 ** ((descriptor[8]! & 7) + 1) : 0) + 1; }
      else throw new Error("Invalid GIF block");
      while (true) { const length = (yield { position, length: 1 })[0]!; position += 1 + length; if (!length) break; }
      if (comment) changes.push({ start, end: position, bytes: new Uint8Array() });
      if (changes.length > 4096) throw new Error("sips metadata chunk limit exceeded");
    }
    const text = properties.get("description");
    if (text !== null && text !== undefined) {
      if (text.length > limit) throw new Error("sips metadata byte limit exceeded");
      const bytes = encoder.encode(text); if (bytes.length > limit) throw new Error("sips metadata byte limit exceeded");
      const length = 3 + bytes.length + Math.ceil(bytes.length / 255);
      if (length > limit) throw new Error("sips metadata byte limit exceeded");
      changes.push({ start: 3, end: 6, bytes: encoder.encode("89a") });
      const comment = new Uint8Array(length); comment.set([33, 254]); let offset = 2;
      for (let start = 0; start < bytes.length; start += 255) { const length = Math.min(255, bytes.length - start); comment[offset++] = length; comment.set(bytes.subarray(start, start + length), offset); offset += length; }
      changes.push({ start: 13 + (header[10]! & 128 ? 3 * 2 ** ((header[10]! & 7) + 1) : 0), end: 13 + (header[10]! & 128 ? 3 * 2 ** ((header[10]! & 7) + 1) : 0), bytes: comment });
    }
    return changes.sort((a, b) => a.start - b.start || a.end - b.end);
  }
  if (!["png", "jpeg", "webp"].includes(format)) throw new Error(`sips metadata editing is not supported for ${format}`);
  const profile = exif(properties, meta);
  if (format === "png") {
    let position = 8;
    while (position + 12 <= size) {
      const header = yield { position, length: 8 }, length = view(header).getUint32(0), type = new TextDecoder().decode(header.subarray(4));
      const end = position + 12 + length;
      if (end > size) throw new Error("Invalid PNG metadata chunk");
      if (type === "eXIf" || (dpi && type === "pHYs")) changes.push({ start: position, end, bytes: new Uint8Array() });
      if (["tEXt", "zTXt", "iTXt"].includes(type)) {
        const prefix = yield { position: position + 8, length: Math.min(80, length) }, endKey = prefix.indexOf(0);
        const key = new TextDecoder().decode(prefix.subarray(0, endKey < 0 ? prefix.length : endKey)).toLowerCase();
        if (key === legacyKeyword || properties.has(key === "comment" ? "description" : key === "author" ? "artist" : key)) changes.push({ start: position, end, bytes: new Uint8Array() });
      }
      if (changes.length > 4096) throw new Error("sips metadata chunk limit exceeded");
      position = end;
      if (type === "IEND") break;
    }
    changes.push({ start: 33, end: 33, bytes: chunk("eXIf", profile, true) });
    if (dpi) { const bytes = new Uint8Array(9); view(bytes).setUint32(0, Math.round(x / 0.0254)); view(bytes).setUint32(4, Math.round(y / 0.0254)); bytes[8] = 1; changes.push({ start: 33, end: 33, bytes: chunk("pHYs", bytes, true) }); }
  } else if (format === "jpeg") {
    let position = 2, insertion = 2;
    while (position + 4 <= size) {
      const header = yield { position, length: 4 };
      if (header[0] !== 255 || header[1] === 218 || header[1] === 217) break;
      const length = view(header).getUint16(2), end = position + length + 2;
      if (length < 2 || end > size) throw new Error("Invalid JPEG metadata segment");
      if (header[1] === 254) {
        const prefix = yield { position: position + 4, length: Math.min(legacyKeyword.length + 1, length - 2) };
        if (properties.has("description") || new TextDecoder().decode(prefix) === `${legacyKeyword}\0`) changes.push({ start: position, end, bytes: new Uint8Array() });
      }
      if ((header[1] === 225 || header[1] === 224) && length >= 8) {
        const prefix = yield { position: position + 4, length: 6 };
        if (header[1] === 225 && new TextDecoder().decode(prefix) === "Exif\0\0") changes.push({ start: position, end, bytes: new Uint8Array() });
        const identifier = new TextDecoder().decode(prefix.subarray(0, 5));
        const jfif = header[1] === 224 && length >= 16 && identifier === "JFIF\0";
        // JFIF and its contiguous JFXX extensions must stay directly after SOI.
        if (header[1] === 224 && position === insertion && (position === 2 ? jfif : identifier === "JFXX\0")) insertion = end;
        if (jfif && dpi) {
          const density = new Uint8Array(5); density[0] = 1; view(density).setUint16(1, Math.min(65535, Math.round(x))); view(density).setUint16(3, Math.min(65535, Math.round(y)));
          changes.push({ start: position + 11, end: position + 16, bytes: density });
        }
      }
      if (changes.length > 4096) throw new Error("sips metadata chunk limit exceeded");
      position = end;
    }
    const segment = new Uint8Array(profile.length + 10); segment.set([255, 225]); view(segment).setUint16(2, profile.length + 8); segment.set(encoder.encode("Exif\0\0"), 4); segment.set(profile, 10);
    changes.push({ start: insertion, end: insertion, bytes: segment });
  } else {
    let position = 12, extended = false;
    while (position + 8 <= size) {
      const header = yield { position, length: 8 }, length = view(header).getUint32(4, true), type = new TextDecoder().decode(header.subarray(0, 4)), end = position + 8 + length + length % 2;
      if (end > size) throw new Error("Invalid WebP metadata chunk");
      if (type === "EXIF") changes.push({ start: position, end, bytes: new Uint8Array() });
      if (type === "VP8X") { const flags = new Uint8Array(yield { position: position + 8, length: 1 }); flags[0] = flags[0]! | 8; changes.push({ start: position + 8, end: position + 9, bytes: flags }); extended = true; }
      if (changes.length > 4096) throw new Error("sips metadata chunk limit exceeded");
      position = end;
    }
    if (!extended) { const bytes = new Uint8Array(10); bytes[0] = 8 | (meta.hasAlpha ? 16 : 0); for (let index = 0; index < 3; index++) { bytes[4 + index] = (meta.width - 1) >>> (8 * index); bytes[7 + index] = (meta.height - 1) >>> (8 * index); } changes.push({ start: 12, end: 12, bytes: chunk("VP8X", bytes, false) }); }
    changes.push({ start: size, end: size, bytes: chunk("EXIF", profile, false) });
    const length = size - 8 + changes.reduce((sum, edit) => sum + edit.bytes.length - (edit.end - edit.start), 0), bytes = new Uint8Array(4);
    if (length > 0xffffffff) throw new Error("WebP image byte limit exceeded");
    view(bytes).setUint32(0, length, true); changes.push({ start: 4, end: 8, bytes });
  }
  return changes.sort((a, b) => a.start - b.start || a.end - b.end);
}

function checkedRange(size: number, range: Range): void {
  if (!Number.isSafeInteger(size) || !Number.isSafeInteger(range.position) || !Number.isSafeInteger(range.length) || range.position < 0 || range.length < 0 || range.position + range.length > size) throw new Error("Truncated image metadata");
}

export function writeProperties(bytes: Uint8Array, format: ImageFormat, properties: ReadonlyMap<string, string | null>, meta: ImageMetadata): Uint8Array {
  const steps = edits(bytes.length, format, properties, meta); let next = steps.next();
  while (!next.done) { checkedRange(bytes.length, next.value); next = steps.next(bytes.subarray(next.value.position, next.value.position + next.value.length)); }
  if (!next.value.length) return bytes;
  const result = new Uint8Array(bytes.length + next.value.reduce((sum, edit) => sum + edit.bytes.length - (edit.end - edit.start), 0));
  let position = 0, offset = 0;
  for (const edit of next.value) { result.set(bytes.subarray(position, edit.start), offset); offset += edit.start - position; result.set(edit.bytes, offset); offset += edit.bytes.length; position = edit.end; }
  result.set(bytes.subarray(position), offset); return result;
}

/** Bounded random reads and streamed copies preserve compressed pixels and caller storage. */
export async function* writePropertiesStream(source: ImageByteSource, format: ImageFormat, properties: ReadonlyMap<string, string | null>, meta: ImageMetadata, signal: AbortSignal): AsyncGenerator<Uint8Array, void> {
  signal.throwIfAborted();
  const read = async (position: number, length: number) => {
    checkedRange(source.size, { position, length });
    const bytes = new Uint8Array(length);
    for (let offset = 0; offset < length; offset += 16384) { signal.throwIfAborted(); const count = Math.min(16384, length - offset), part = await source.read(position + offset, count, { signal }); signal.throwIfAborted(); if (part.length !== count) throw new Error("Truncated image metadata source"); bytes.set(part, offset); }
    return bytes;
  };
  const steps = edits(source.size, format, properties, meta); let next = steps.next(), work = 63;
  while (!next.done) { if (++work % 64 === 0) await yieldTurn(signal); next = steps.next(await read(next.value.position, next.value.length)); }
  let position = 0;
  for (const edit of [...next.value, { start: source.size, end: source.size, bytes: new Uint8Array() }]) {
    while (position < edit.start) { if (++work % 64 === 0) await yieldTurn(signal); const length = Math.min(16384, edit.start - position); yield await read(position, length); position += length; }
    for (let offset = 0; offset < edit.bytes.length; offset += 16384) { signal.throwIfAborted(); yield edit.bytes.slice(offset, offset + 16384); }
    position = edit.end;
  }
  signal.throwIfAborted();
}
