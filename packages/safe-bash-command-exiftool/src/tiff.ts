import { editScalar } from "./shifts.js";
import { exifPrintConversions, inspectExif, type AddJpegTag } from "./jpeg-exif.js";
import type { MetadataTag, TagAssignment } from "./png.js";
import { Resources, type EngineOptions } from "./resources.js";
import { gpsTags } from "./jpeg-tags.js";

const gpsWriteTags = { GPSVersionID: 0, GPSLatitudeRef: 1, GPSLatitude: 2, GPSLongitudeRef: 3, GPSLongitude: 4, GPSAltitudeRef: 5, GPSAltitude: 6, GPSTimeStamp: 7, GPSDateStamp: 29 };

export const tiffWriteTags: Readonly<Record<string, number>> = Object.freeze({ ...gpsWriteTags, ExposureTime: 0x829a, FNumber: 0x829d, ISO: 0x8827, SensitivityType: 0x8830, Flash: 0x9209, FocalLength: 0x920a, LensInfo: 0xa432, LensModel: 0xa434, Author: 0x013b, DateTime: 0x0132, XResolution: 0x011a, YResolution: 0x011b, ResolutionUnit: 0x0128, ImageDescription: 0x010e, Make: 0x010f, Model: 0x0110, Orientation: 0x0112, Software: 0x0131, ModifyDate: 0x0132, UserComment: 0x9286, DateTimeOriginal: 0x9003, CreateDate: 0x9004, Artist: 0x013b, Copyright: 0x8298 });
const jpegReadIfd0Tags: Readonly<Record<number, string>> = Object.freeze({
  0x010e: "ImageDescription",
  0x010f: "Make",
  0x0110: "Model",
  0x0112: "Orientation",
  0x011a: "XResolution",
  0x011b: "YResolution",
  0x0128: "ResolutionUnit",
  0x0131: "Software",
  0x0132: "ModifyDate",
  0x013b: "Artist",
  0x8298: "Copyright"
});
const jpegReadExifIfdTags: Readonly<Record<number, string>> = Object.freeze({
  0x829a: "ExposureTime",
  0x829d: "FNumber",
  0x8827: "ISO",
  0x8830: "SensitivityType",
  0x9003: "DateTimeOriginal",
  0x9004: "CreateDate",
  0x9286: "UserComment",
  0x9209: "Flash",
  0x920a: "FocalLength",
  0xa432: "LensInfo",
  0xa434: "LensModel"
});
function lensInfoValues(value: string, numeric: boolean): string[] {
  if (!numeric) {
    const mm = value.indexOf("mm");
    if (mm >= 0) {
      const focal = value.slice(0, mm).trimEnd();
      let start = focal.length;
      while (start && "0123456789.-".includes(focal[start - 1]!)) start--;
      const focalRange = focal.slice(start).split("-");
      for (let index = mm + 2; index < value.length; index++) {
        if (value[index] !== "f" && value[index] !== "F") continue;
        let aperture = index + 1;
        if (value[aperture] === "/") aperture++;
        while (aperture < value.length && !value[aperture]!.trim()) aperture++;
        let end = aperture;
        while (end < value.length && "0123456789.-".includes(value[end]!)) end++;
        const apertureRange = value.slice(aperture, end).split("-");
        if ([focalRange, apertureRange].every(range => range.length <= 2 && range.every(term => term !== "" && Number.isFinite(Number(term))))) {
          return [focalRange[0]!, focalRange[1] || focalRange[0]!, apertureRange[0]!, apertureRange[1] || apertureRange[0]!];
        }
      }
    }
  }
  return value.replaceAll("\t", " ").replaceAll("\r", " ").replaceAll("\n", " ").trim().split(" ").filter(Boolean);
}
function tiff(bytes: Uint8Array) {
  if (bytes.length < 8) throw new Error("Truncated EXIF header");
  const little = bytes[0] === 73 && bytes[1] === 73;
  if (!little && !(bytes[0] === 77 && bytes[1] === 77)) throw new Error("Invalid EXIF byte order");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (view.getUint16(2, little) !== 42) throw new Error("Invalid EXIF header");
  const offset = view.getUint32(4, little);
  if (offset < 8 || offset > bytes.length - 2) throw new Error("Invalid EXIF directory");
  const count = view.getUint16(offset, little);
  if (count * 12 + 6 > bytes.length - offset) throw new Error("Truncated EXIF directory");
  return { bytes, view, little, offset, count };
}
export function rewriteExif(input: Uint8Array, changes: ReadonlyMap<number, Pick<TagAssignment, "value" | "numeric">>, resources: Resources, compact: boolean): Uint8Array {
  const base = tiff(input);
// Keep opaque data at its existing offsets; reclaim the supported directories
// and values before rebuilding a compact tail.
let bytes: Uint8Array = base.bytes;
type Value = { type: number; count: number; bytes: Uint8Array };
const rootChanges = new Map<number, Value | undefined>();
const exifChanges = new Map<number, Value | undefined>();
const gpsChanges = new Map<number, Value | undefined>();
const deleteThumbnail = compact && changes.has(0x0201);
const thumbnailIfd = deleteThumbnail ? base.view.getUint32(base.offset + 2 + base.count * 12, base.little) : 0;
const thumbnailChanges = new Map<number, Value | undefined>([[0x0201, undefined], [0x0202, undefined]]);
let thumbnailOffset: number | undefined, thumbnailLength: number | undefined;
for (const [tag, change] of changes) {
  if (deleteThumbnail && tag === 0x0201) continue;
  let value = change.value;
  let encoded: Value | undefined;
  const gps = Object.hasOwn(gpsTags, tag);
  if (gps) {
    resources.admit("work", value.length + 128);
    resources.admit("retained", value.length * 8 + 1024);
  }
  if (value !== "") {
    if (gps && [0, 5].includes(tag)) {
      const values = value.split(" ").map(Number);
      if (values.length !== (tag === 0 ? 4 : 1) || values.some(n => !Number.isInteger(n) || n < 0 || n > (tag === 5 ? 1 : 255))) throw new Error("Invalid GPS byte value");
      encoded = { type: 1, count: values.length, bytes: new Uint8Array(values) };
    } else if (gps && [2, 4, 6, 7].includes(tag)) {
      let values = value.split(" ").map(Number);
      if (tag === 2 || tag === 4) {
        const coordinate = Number(value);
        if (!Number.isFinite(coordinate) || coordinate < 0 || coordinate > (tag === 2 ? 90 : 180)) throw new Error("Invalid GPS coordinate");
        const degrees = Math.floor(coordinate), minutes = Math.floor((coordinate - degrees) * 60);
        values = [degrees, minutes, ((coordinate - degrees) * 60 - minutes) * 60];
      }
      if (values.length !== (tag === 6 ? 1 : 3) || values.some(n => !Number.isFinite(n) || n < 0)) throw new Error("Invalid GPS rational value");
      const data = new Uint8Array(values.length * 8), view = new DataView(data.buffer);
      for (const [index, number] of values.entries()) {
        let numerator = Math.round(number * 1000000), denominator = 1000000;
        let a = numerator, b = denominator;
        while (b) { const remainder = a % b; a = b; b = remainder; }
        numerator /= a; denominator /= a;
        if (!Number.isSafeInteger(numerator) || numerator > 0xffffffff) throw new Error("GPS value is outside the TIFF RATIONAL range");
        view.setUint32(index * 8, numerator, base.little);
        view.setUint32(index * 8 + 4, denominator, base.little);
      }
      encoded = { type: 5, count: values.length, bytes: data };
    } else if (tag === 0x0112 || tag === 0x0128) {
      const maximum = tag === 0x0112 ? "8" : "3";
      if (value.length !== 1 || value < "1" || value > maximum) throw new Error(tag === 0x0112 ? "Orientation must be an integer from 1 to 8" : "ResolutionUnit must be an integer from 1 to 3");
      const data = new Uint8Array(2);
      new DataView(data.buffer).setUint16(0, Number(value), base.little);
      encoded = { type: 3, count: 1, bytes: data };
    } else if (tag === 0x8827 || tag === 0x8830 || tag === 0x9209) {
      const name = jpegReadExifIfdTags[tag]!;
      if (exifPrintConversions[name] && !change.numeric) {
        value = Object.entries(exifPrintConversions[name]).find(([, label]) => label.toLowerCase() === value.toLowerCase())?.[0] ?? value;
      }
      if (tag === 0x8827 && !change.numeric) value = value.replaceAll(",", "");
      const values = tag === 0x8827
        ? value.replaceAll("\t", " ").replaceAll("\r", " ").replaceAll("\n", " ").trim().split(" ").filter(Boolean)
        : [value];
      if (!values.length) throw new Error(name + " must contain at least one integer");
      const data = new Uint8Array(values.length * 2), view = new DataView(data.buffer);
      for (const [index, value] of values.entries()) {
        const number = Number(value);
        if (!Number.isInteger(number) || number < 0 || number > 65535) throw new Error(name + " must be an integer from 0 to 65535");
        view.setUint16(index * 2, number, base.little);
      }
      encoded = { type: 3, count: values.length, bytes: data };
    } else if ([0x011a, 0x011b, 0x829a, 0x829d, 0x920a, 0xa432].includes(tag)) {
      if (tag === 0x920a && !change.numeric && value.endsWith("mm")) value = value.slice(0, -2).trimEnd();
      const lens = tag === 0xa432;
      const values = lens ? lensInfoValues(value, change.numeric === true) : [value];
      if (lens && values.length !== 4) throw new Error("LensInfo must contain four unsigned rationals");
      const data = new Uint8Array(values.length * 8), view = new DataView(data.buffer);
      for (const [index, value] of values.entries()) {
        const terms = value.split("/");
        let numerator = Number(terms[0]), denominator = terms.length === 2 ? Number(terms[1]) : 1;
        if (terms.length > 2 || !terms[0]!.trim() || !Number.isFinite(numerator) || !Number.isFinite(denominator) || (lens ? numerator < 0 : numerator <= 0) || denominator <= 0) throw new Error(lens ? "LensInfo must contain four unsigned rationals" : "Resolution must be a positive rational");
        if (terms.length === 1) {
          while (!Number.isInteger(numerator) && denominator < 1000000) { numerator *= 10; denominator *= 10; }
          numerator = Math.round(numerator);
        }
        let a = numerator, b = denominator;
        while (b) { const remainder = a % b; a = b; b = remainder; }
        numerator /= a; denominator /= a;
        if (!Number.isInteger(numerator) || numerator < (lens ? 0 : 1) || numerator > 0xffffffff || !Number.isInteger(denominator) || denominator <= 0 || denominator > 0xffffffff) throw new Error(lens ? "LensInfo is outside the TIFF RATIONAL range" : "Resolution is outside the TIFF RATIONAL range");
        view.setUint32(index * 8, numerator, base.little); view.setUint32(index * 8 + 4, denominator, base.little);
      }
      encoded = { type: 5, count: values.length, bytes: data };
    } else if (tag === 0x9286) {
      const ascii = [...value].every(char => char.charCodeAt(0) < 128);
      const data = new Uint8Array(8 + (ascii ? value.length : value.length * 2));
      data.set(new TextEncoder().encode(ascii ? "ASCII" : "UNICODE"));
      if (ascii) data.set(new TextEncoder().encode(value), 8);
      else {
        const view = new DataView(data.buffer);
        for (let i = 0; i < value.length; i++) view.setUint16(8 + i * 2, value.charCodeAt(i), base.little);
      }
      encoded = { type: 7, count: data.length, bytes: data };
    } else {
      if (!change.numeric && [0x0132, 0x9003, 0x9004].includes(tag)
        && value.length >= 19 && [":", "-"].includes(value[4]!) && value[7] === value[4]
        && [" ", "T"].includes(value[10]!) && value[13] === ":" && value[16] === ":"
        && [0,1,2,3,5,6,8,9,11,12,14,15,17,18].every(index => value[index]! >= "0" && value[index]! <= "9")) {
        // EXIF InverseDateTime($val, 0) stores wall time without fractions or timezone.
        value = value.slice(0, 4) + ":" + value.slice(5, 7) + ":" + value.slice(8, 10) + " " + value.slice(11, 19);
      }
      if (tag === 0x8298 && !change.numeric) {
        // PrintConvInv uses the first line break as the photographer/editor boundary.
        const newline = value.indexOf("\n"), carriage = value.indexOf("\r");
        const split = newline < 0 ? carriage : carriage < 0 ? newline : Math.min(newline, carriage);
        if (split >= 0) {
          const photographer = value.slice(0, split).trimEnd();
          const editor = value.slice(split).trimStart();
          value = editor ? (photographer || " ") + "\0" + editor : photographer;
        }
      }
      const data = new TextEncoder().encode(value + "\0");
      encoded = { type: 2, count: data.length, bytes: data };
    }
  }
  (gps ? gpsChanges : Object.hasOwn(jpegReadExifIfdTags, tag) ? exifChanges : rootChanges).set(tag, encoded);
}
let oldExifOffset = 0;
let oldGpsOffset = 0;
for (let i = 0; i < base.count; i++) {
  const entry = base.offset + 2 + i * 12;
  if (gpsChanges.size && base.view.getUint16(entry, base.little) === 0x8825) {
    if (base.view.getUint16(entry + 2, base.little) !== 4 || base.view.getUint32(entry + 4, base.little) !== 1) throw new Error("Invalid GPS directory pointer");
    oldGpsOffset = base.view.getUint32(entry + 8, base.little);
  }
  if (base.view.getUint16(entry, base.little) === 0x8769) {
    if (base.view.getUint16(entry + 2, base.little) !== 4 || base.view.getUint32(entry + 4, base.little) !== 1) throw new Error("Invalid ExifIFD pointer");
    oldExifOffset = base.view.getUint32(entry + 8, base.little);
  }
}
resources.admit("retained", base.bytes.length * 2);
const reclaim = new Uint8Array(base.bytes.length);
const protectedBytes = new Uint8Array(base.bytes.length);
protectedBytes.fill(1, 0, 8);
const widths: Readonly<Record<number, number>> = {1:1,2:1,3:2,4:4,5:8,6:1,7:1,8:2,9:4,10:8,11:4,12:8,13:4};
const visited = new Set<number>();
const protectedDirectories = new Set<number>();
const pending: {offset:number; updates?:Map<number,Value | undefined>; names?:Readonly<Record<number,string>>}[] = [
  {offset:oldExifOffset,updates:exifChanges,names:jpegReadExifIfdTags},
  {offset:base.offset,updates:rootChanges,names:jpegReadIfd0Tags}
];
while (pending.length) {
  const directory = pending.pop()!;
  const { offset } = directory;
  let { updates, names } = directory;
  if (thumbnailIfd && offset === thumbnailIfd) {
    if (updates) throw new Error("Overlapping EXIF thumbnail directory");
    updates = thumbnailChanges;
    names = { 0x0201: "ThumbnailOffset", 0x0202: "ThumbnailLength" };
  }
  const seen = compact || updates ? visited : protectedDirectories;
  if (!offset || seen.has(offset)) continue;
  resources.signal.throwIfAborted();
  seen.add(offset);
  if (offset < 8 || offset > base.bytes.length - 2) throw new Error("Invalid EXIF directory");
  const count = base.view.getUint16(offset, base.little), end = offset + 6 + count * 12;
  if (end > base.bytes.length) throw new Error("Truncated EXIF directory");
  resources.admit("work", count * 12);
  (updates ? reclaim : protectedBytes).fill(1, offset, end);
  const imageFields = new Map<number, { start: number; count: number; width: number }>();
  for (let i = 0; i < count; i++) {
    const entry = offset + 2 + i * 12;
    const tag = base.view.getUint16(entry, base.little), type = base.view.getUint16(entry + 2, base.little);
    const count = base.view.getUint32(entry + 4, base.little), width = widths[type];
    if (!width) throw new Error("Unsupported EXIF field type: " + type);
    if (offset === thumbnailIfd && (tag === 0x0201 || tag === 0x0202)) {
      if (type !== 4 || count !== 1) throw new Error("Invalid EXIF thumbnail reference");
      const value = base.view.getUint32(entry + 8, base.little);
      if (tag === 0x0201) {
        if (thumbnailOffset !== undefined) throw new Error("Duplicate EXIF thumbnail offset");
        thumbnailOffset = value;
      } else {
        if (thumbnailLength !== undefined) throw new Error("Duplicate EXIF thumbnail length");
        thumbnailLength = value;
      }
    }
    const length = count * width, start = length <= 4 ? entry + 8 : base.view.getUint32(entry + 8, base.little);
    if (start > base.bytes.length || length > base.bytes.length - start) throw new Error("Truncated EXIF value");
    resources.admit("work", length);
    if (!compact && [273, 279, 324, 325, 513, 514].includes(tag)) {
      resources.admit("retained", 64);
      if (type === 3 || type === 4) imageFields.set(tag, { start, count, width });
      else { resources.admit("work", base.bytes.length); protectedBytes.fill(1); }
    }
    if (updates && names && Object.hasOwn(names, tag)) {
      if (!updates.has(tag)) updates.set(tag, {type, count, bytes:base.bytes.subarray(start,start + length)});
      if (length > 4) {
        reclaim.fill(1, start, start + length);
        if (length % 2 && base.bytes[start + length] === 0) reclaim[start + length] = 1;
      }
    } else if (length > 4) protectedBytes.fill(1, start, start + length);
    // Standard directory pointers and thumbnail payloads remain fixed.
    if ([0x8769,0x8825,0xa005,0x014a].includes(tag) && (type === 4 || type === 13)) {
      for (let j = 0; j < count; j++) {
        const child = base.view.getUint32(start + j * 4, base.little);
        if (tag !== 0x8769 || !updates) {
          resources.admit("retained", 64);
          pending.push({offset:child});
        }
      }
    }
  }
  // Pixel payloads can alias metadata. Keep their entire prefix fixed; only
  // a metadata-only tail may be reclaimed, never a strip, tile or thumbnail.
  for (const [offsetTag, countTag] of [[273, 279], [324, 325], [513, 514]] as const) {
    const offsets = imageFields.get(offsetTag), lengths = imageFields.get(countTag);
    if (!offsets && !lengths) continue;
    if (!offsets || !lengths || offsets.count !== lengths.count) {
      resources.admit("work", base.bytes.length);
      protectedBytes.fill(1);
      continue;
    }
    resources.admit("work", offsets.count * 8);
    let pixelEnd = 0;
    for (let i = 0; i < offsets.count; i++) {
      const start = offsets.width === 2 ? base.view.getUint16(offsets.start + i * 2, base.little) : base.view.getUint32(offsets.start + i * 4, base.little);
      const length = lengths.width === 2 ? base.view.getUint16(lengths.start + i * 2, base.little) : base.view.getUint32(lengths.start + i * 4, base.little);
      pixelEnd = Math.max(pixelEnd, start + length);
    }
    resources.admit("work", Math.min(pixelEnd, base.bytes.length));
    protectedBytes.fill(1, 0, pixelEnd);
  }
  resources.admit("retained", 64);
  pending.push({offset:base.view.getUint32(end - 4, base.little)});
}
if (thumbnailOffset !== undefined || thumbnailLength !== undefined) {
  if (!thumbnailOffset || !thumbnailLength || thumbnailOffset > base.bytes.length || thumbnailLength > base.bytes.length - thumbnailOffset) throw new Error("Invalid EXIF thumbnail range");
  resources.admit("work", thumbnailLength);
  for (let i = thumbnailOffset; i < thumbnailOffset + thumbnailLength; i++) {
    if (reclaim[i] || protectedBytes[i]) throw new Error("Overlapping EXIF thumbnail data");
  }
  reclaim.fill(1, thumbnailOffset, thumbnailOffset + thumbnailLength);
}
let retainedEnd = base.bytes.length;
while (retainedEnd > 8 && reclaim[retainedEnd - 1] && !protectedBytes[retainedEnd - 1]) retainedEnd--;
// TIFF keeps its original layout until the root directory is wholly in the
// reclaimable tail. Subsequent rewrites reuse that tail without moving pixels.
if (!compact && retainedEnd > base.offset) retainedEnd = base.bytes.length;
bytes = base.bytes.subarray(0, retainedEnd);
if (deleteThumbnail) {
  resources.admit("retained", retainedEnd);
  resources.admit("work", retainedEnd);
  bytes = bytes.slice();
  // Erase reclaimed directories as well as the payload: no stale references or
  // recoverable thumbnail remain in padding. Opaque metadata keeps its offsets.
  for (let i = 8; i < retainedEnd; i++) if (reclaim[i] && !protectedBytes[i]) bytes[i] = 0;
}
let nextThumbnailIfd = thumbnailIfd;
const appendDirectory = (oldOffset: number, updates: Map<number, Value | undefined>): number => {
  const entries = new Map<number, Uint8Array>();
  let next = 0;
  if (oldOffset) {
    if (oldOffset < 8 || oldOffset > base.bytes.length - 2) throw new Error("Invalid EXIF directory");
    const count = base.view.getUint16(oldOffset, base.little);
    if (count * 12 + 6 > base.bytes.length - oldOffset) throw new Error("Truncated EXIF directory");
    for (let i = 0; i < count; i++) {
      const start = oldOffset + 2 + i * 12;
      const tag = base.view.getUint16(start, base.little);
      if (!updates.has(tag)) entries.set(tag, base.bytes.subarray(start, start + 12));
    }
    next = oldOffset === base.offset && deleteThumbnail ? nextThumbnailIfd : base.view.getUint32(oldOffset + 2 + count * 12, base.little);
  }
  for (const [tag, value] of updates) if (value) entries.set(tag, new Uint8Array(12));
  const offset = bytes.length + bytes.length % 2;
  const count = entries.size;
  const dataStart = offset + 6 + count * 12;
  let length = dataStart;
  for (const value of updates.values()) if (value && value.bytes.length > 4) length += value.bytes.length + value.bytes.length % 2;
  if ((compact && length + 8 > 65535) || length > 0xffffffff || count > 65535) throw new Error("EXIF segment too large");
  resources.admit("retained", length * 3 + count * 128);
  resources.admit("work", length * 4);
  const result = new Uint8Array(length);
  result.set(bytes);
  const view = new DataView(result.buffer);
  view.setUint16(offset, count, base.little);
  view.setUint32(offset + 2 + count * 12, next, base.little);
  let cursor = dataStart;
  [...entries].sort(([a], [b]) => a - b).forEach(([tag, entry], i) => {
    const p = offset + 2 + i * 12;
    result.set(entry, p);
    const value = updates.get(tag);
    if (!value) return;
    view.setUint16(p, tag, base.little);
    view.setUint16(p + 2, value.type, base.little);
    view.setUint32(p + 4, value.count, base.little);
    if (value.bytes.length <= 4) result.set(value.bytes, p + 8);
    else {
      view.setUint32(p + 8, cursor, base.little);
      result.set(value.bytes, cursor);
      cursor += value.bytes.length + value.bytes.length % 2;
    }
  });
  bytes = result;
  return offset;
};
if (thumbnailIfd) nextThumbnailIfd = appendDirectory(thumbnailIfd, thumbnailChanges);
if (exifChanges.size || oldExifOffset) {
  const offset = appendDirectory(oldExifOffset, exifChanges);
  const pointer = new Uint8Array(4);
  new DataView(pointer.buffer).setUint32(0, offset, base.little);
  rootChanges.set(0x8769, { type: 4, count: 1, bytes: pointer });
}
if (gpsChanges.size) {
  const offset = appendDirectory(oldGpsOffset, gpsChanges);
  const pointer = new Uint8Array(4);
  new DataView(pointer.buffer).setUint32(0, offset, base.little);
  rootChanges.set(0x8825, { type: 4, count: 1, bytes: pointer });
}
const offset = appendDirectory(base.offset, rootChanges);
new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(4, offset, base.little);
  return bytes;
}

export function inspectTiff(input: Uint8Array, options: EngineOptions | Resources): { readonly tags: readonly MetadataTag[] } {
  const resources = options instanceof Resources ? options : new Resources(options);
  resources.admit("input", input.length);
  resources.admit("work", input.length * 8);
  resources.admit("retained", input.length * 4);
  const tags: MetadataTag[] = [];
  const add: AddJpegTag = (name, value, group, offset, details) => {
    resources.admit("decoded", value.length * 2);
    resources.admit("retained", value.length * 8 + 256);
    tags.push({ name, rawName: name, chunkType: "TIFF", index: tags.length, group, instance: 0, offset, value, raw: details?.raw ?? new TextEncoder().encode(value), ...details });
  };
  add("FileType", "TIFF", "File", 0); add("MIMEType", "image/tiff", "File", 0);
  inspectExif(input, resources, add);
  return { tags };
}

export function editTiff(input: Uint8Array, assignments: readonly TagAssignment[], options: EngineOptions | Resources): Uint8Array {
  const resources = options instanceof Resources ? options : new Resources(options);
  resources.admit("input", input.length);
  resources.admit("work", input.length * 8);
  resources.admit("retained", input.length * 4);
  const changes = new Map<number, Pick<TagAssignment, "value" | "numeric">>();
  const current = new Map<number, string>();
  if (assignments.some(a => a.operation !== "set")) inspectExif(input, resources, (name, value, group) => {
    const tag = tiffWriteTags[name];
    // Root tags are rewritten in IFD0, so later pages must not supply their before-values.
    if (tag !== undefined && (!Object.hasOwn(jpegReadIfd0Tags, tag) || group === "IFD0")) current.set(tag, value);
  });
  for (const assignment of assignments) {
    resources.admit("work", assignment.name.length * 32 + assignment.value.length);
    resources.admit("retained", assignment.value.length * 8 + 256);
    const name = Object.keys(tiffWriteTags).find(name => name.toLowerCase() === assignment.name.toLowerCase());
    if (!name) throw new Error("Tag write not yet supported: " + assignment.name);
    if (assignment.value.includes("\0")) throw new Error("EXIF text cannot contain NUL");
    const tag = tiffWriteTags[name]!;
    const before = current.get(tag);
    const after = editScalar(before, { ...assignment, name });
    if (assignment.operation === "set" || before !== after) changes.set(tag, { value: after ?? "", numeric: assignment.numeric === true });
    if (after === undefined) current.delete(tag); else current.set(tag, after);
  }
  if (!changes.size) return input;
  // Rebuild the metadata tail, preserving all existing pixel/RAW data and offsets.
  const result = rewriteExif(input, changes, resources, false);
  resources.admit("output", result.length);
  return result;
}
