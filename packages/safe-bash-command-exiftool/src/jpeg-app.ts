import { readRicohRmeta } from "./jpeg-rmeta.js";
import { inspectIcc } from "./icc.js";
import { inspectXmp } from "./xmp.js";
import { iptcTags, kodakMetaTags, stimTags } from "./jpeg-tags.js";
import { inspectExif, printExposureTime, type AddJpegTag } from "./jpeg-exif.js";
import type { Resources } from "./resources.js";

export function readJpegApp(parts: readonly { marker: number; start: number; payload: Uint8Array }[], resources: Resources, add: AddJpegTag): void {
  const profiles = new Map<number, Uint8Array>();
  let profileCount = 0, profileLength = 0, profileOffset = 0;
  const packets: Uint8Array[] = [];
  for (const part of parts) {
    resources.admit("work", part.payload.length);
    const bytes = part.payload, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const signature = new TextDecoder().decode(bytes.subarray(0, 29));
    if (part.marker === 236 && !signature.startsWith("Ducky")) {
      // APP12 Picture Info stores Shutter (and its shtr alias) in microseconds.
      resources.admit("decoded", bytes.length * 2);
      resources.admit("retained", bytes.length * 8 + 128);
      const text = new TextDecoder("latin1").decode(bytes);
      let start = 0;
      for (let end = 0; end <= text.length; end++) {
        resources.admit("work", 1);
        if (end < text.length && text[end]! > " " && text[end] !== "[" && text[end] !== "]") continue;
        const token = text.slice(start, end);
        if (token.startsWith("Shutter=") || token.startsWith("shtr=")) {
          const value = token.slice(token.indexOf("=") + 1);
          const seconds = Number(value) / 1e6;
          if (value && Number.isFinite(seconds)) {
            resources.admit("decoded", 128);
            resources.admit("retained", 256);
            add("ExposureTime", String(seconds), "PictureInfo", part.start + 4 + start, { printValue: printExposureTime(seconds) });
          }
        }
        start = end + 1;
      }
    }
    if (part.marker === 227 && signature.startsWith("Meta\0\0")) {
      inspectExif(bytes.subarray(6), resources, add, part.start + 10, undefined, undefined, false,
        { group: "MetaIFD", names: kodakMetaTags });
    }
    if (part.marker === 227 && signature.startsWith("Stim\0\0")) {
      inspectExif(bytes.subarray(6), resources, add, part.start + 10, undefined, undefined, false,
        { group: "Stim", names: stimTags });
    }
    if (part.marker === 236 && signature.startsWith("Ducky")) {
      let cursor = 5;
      while (cursor < bytes.length) {
        resources.admit("work", 8);
        if (bytes.length - cursor < 2) throw new Error("Truncated Ducky record");
        const id = view.getUint16(cursor); cursor += 2;
        if (id === 0) break;
        if (bytes.length - cursor < 2) throw new Error("Truncated Ducky record");
        const size = view.getUint16(cursor); cursor += 2;
        if (size > bytes.length - cursor) throw new Error("Truncated Ducky record");
        if (id === 1) {
          if (size !== 4) throw new Error("Invalid Ducky Quality length");
          // An unsigned int32 has at most ten digits, plus the display percent.
          resources.admit("decoded", 42);
          resources.admit("retained", 42);
          const value = String(view.getUint32(cursor));
          add("Quality", value, "Ducky", part.start + 4 + cursor, { printValue: value + "%" });
        }
        if (id === 2 || id === 3) {
          if (size < 4 || size % 2) throw new Error("Invalid Ducky text length");
          // ExifTool ignores the character count; the record bounds the UTF-16BE text.
          const length = size - 4;
          resources.admit("work", length);
          resources.admit("decoded", length);
          resources.admit("retained", length);
          const value = new TextDecoder("utf-16be").decode(bytes.subarray(cursor + 4, cursor + size));
          add(id === 2 ? "Comment" : "Copyright", value, "Ducky", part.start + 4 + cursor);
        }
        cursor += size;
      }
    }
    if (part.marker === 224 && signature.slice(6, 14) === "HEAPJPGM"
      && (signature.startsWith("II") || signature.startsWith("MM"))) {
      const little = bytes[0] === 73, base = view.getUint32(2, little);
      if (base < 14 || base > bytes.length - 6) throw new Error("Invalid CIFF header");
      resources.admit("retained", 128);
      const pending = [{ base, end: bytes.length }], visited = new Set<number>();
      while (pending.length) {
        resources.admit("work", 16);
        const { base, end } = pending.pop()!;
        const directory = base + view.getUint32(end - 4, little);
        if (directory > end - 6 || visited.has(directory)) throw new Error("Invalid CIFF directory");
        resources.admit("retained", 64);
        visited.add(directory);
        const count = view.getUint16(directory, little);
        if (count * 10 > end - 4 - directory - 2) throw new Error("Invalid CIFF directory");
        for (let index = 0; index < count; index++) {
          resources.admit("work", 16);
          const entry = directory + 2 + index * 10, tag = view.getUint16(entry, little);
          if (tag & 0x8000) throw new Error("Invalid CIFF tag");
          const id = tag & 0x3fff, type = tag & 0x3800, inline = (tag & 0x4000) !== 0;
          const child = !inline && (type === 0x2800 || type === 0x3000);
          if (id !== 0x0810 && !child) continue;
          const size = inline ? 8 : view.getUint32(entry + 2, little);
          const start = inline ? entry + 2 : base + view.getUint32(entry + 6, little);
          if (start > end || size > end - start) throw new Error("Invalid CIFF value");
          if (child) {
            if (size < 6) throw new Error("Invalid CIFF directory");
            resources.admit("retained", 128);
            pending.push({ base: start, end: start + size });
            continue;
          }
          resources.admit("work", size * 2);
          resources.admit("decoded", size * 2);
          resources.admit("retained", size * 4);
          const raw = bytes.subarray(start, start + size), nul = raw.indexOf(0);
          const value = new TextDecoder().decode(nul < 0 ? raw : raw.subarray(0, nul));
          add("OwnerName", value, "CIFF", part.start + 4 + start, { id });
        }
      }
    }
    if (part.marker === 229 && signature.startsWith("RMETA\0")) readRicohRmeta(bytes, part.start + 4, resources, add);
    if (part.marker === 232 && signature.startsWith("SPIFF\0")) {
      // Version and profile precede the extra two bytes in ExifTool's 1.2 sample.
      // These offsets do not impose that sample's dimension layout on other APP8 data.
      if (bytes.length >= 8) {
        resources.admit("work", 32);
        resources.admit("decoded", 28);
        resources.admit("retained", 28);
        add("SPIFFVersion", `${bytes[6]} ${bytes[7]}`, "SPIFF", part.start + 10, {
          printValue: `${bytes[6]}.${bytes[7]}`,
        });
      }
      if (bytes.length >= 9) {
        resources.admit("work", 32);
        resources.admit("decoded", 64);
        resources.admit("retained", 64);
        const profile = bytes[8]!;
        add("ProfileID", String(profile), "SPIFF", part.start + 12, {
          printValue: ["Not Specified", "Continuous-tone Base", "Continuous-tone Progressive", "Bi-level Facsimile", "Continuous-tone Facsimile"][profile] ?? `Unknown (${profile})`,
        });
      }
    }
    if (part.marker === 225 && signature === "http://ns.adobe.com/xap/1.0/\0") {
      packets.push(bytes.subarray(29));
      resources.admit("retained", 64);
    }
    if (part.marker === 226 && signature.startsWith("ICC_PROFILE\0")) {
      const index = bytes[12], count = bytes[13];
      if (!index || !count || index > count || (profileCount && profileCount !== count) || profiles.has(index)) throw new Error("Invalid JPEG ICC sequence");
      profiles.set(index, bytes.subarray(14));
      profileCount = count;
      profileLength += bytes.length - 14;
      profileOffset = part.start + 18;
      resources.admit("retained", 128);
    }
    if (part.marker !== 237 || !signature.startsWith("Photoshop 3.0\0")) continue;
    let cursor = 14;
    while (cursor < bytes.length) {
      resources.admit("work", 32);
      if (cursor + 7 > bytes.length || new TextDecoder().decode(bytes.subarray(cursor, cursor + 4)) !== "8BIM") throw new Error("Invalid Photoshop resource");
      const id = view.getUint16(cursor + 4), nameLength = bytes[cursor + 6]! + 1;
      cursor += 6 + nameLength + nameLength % 2;
      if (cursor + 4 > bytes.length) throw new Error("Truncated Photoshop resource");
      const size = view.getUint32(cursor); cursor += 4;
      if (size > bytes.length - cursor) throw new Error("Truncated Photoshop resource");
      if (id === 0x03ed) {
        if (size < 16) throw new Error("Truncated Photoshop resolution info");
        resources.admit("work", 128);
        resources.admit("retained", 1024);
        resources.admit("decoded", 256);
        for (let axis = 0; axis < 2; axis++) {
          const offset = cursor + axis * 8, suffix = axis === 0 ? "X" : "Y";
          const resolution = view.getUint32(offset) / 65536;
          add(suffix + "Resolution", String(resolution), "Photoshop", part.start + 4 + offset, {
            printValue: String(Math.floor(resolution * 100 + 0.5) / 100),
          });
          const unit = view.getUint16(offset + 4);
          add("DisplayedUnits" + suffix, String(unit), "Photoshop", part.start + 8 + offset, {
            printValue: unit === 1 ? "inches" : unit === 2 ? "cm" : `Unknown (${unit})`,
          });
        }
      }
      if (id === 0x040d || id === 0x0419) {
        if (size < 4) throw new Error("Truncated Photoshop global lighting value");
        resources.admit("work", 4);
        // Reserve the ten decimal digits of an unsigned 32-bit value before decoding.
        resources.admit("decoded", 20);
        resources.admit("retained", 20);
        add(id === 0x040d ? "GlobalAngle" : "GlobalAltitude", String(view.getUint32(cursor)), "Photoshop", part.start + 4 + cursor);
      }
      if (id === 0x0404) readIptc(bytes.subarray(cursor, cursor + size), part.start + 4 + cursor, resources, add);
      if (id === 0x040a) {
        if (size !== 1) throw new Error("Invalid Photoshop CopyrightFlag length");
        resources.admit("decoded", 32);
        resources.admit("retained", 32);
        const value = bytes[cursor]!;
        add("CopyrightFlag", String(value), "Photoshop", part.start + 4 + cursor,
          { id, printValue: value === 0 ? "False" : value === 1 ? "True" : "Unknown (" + value + ")" });
      }
      cursor += size + size % 2;
    }
  }
  if (profileCount) {
    if (profiles.size !== profileCount) throw new Error("Incomplete JPEG ICC profile");
    resources.admit("retained", profileLength);
    resources.admit("work", profileLength);
    const profile = new Uint8Array(profileLength);
    let offset = 0;
    for (let index = 1; index <= profileCount; index++) { const part = profiles.get(index)!; profile.set(part, offset); offset += part.length; }
    add("ICC_Profile", `(Binary data ${profile.length} bytes, use -b option to extract)`, "ICC_Profile", profileOffset, { raw: profile, binary: true });
    inspectIcc(profile, resources, (name, value, printValue) => add(name, value, "ICC_Profile", profileOffset, printValue === undefined ? undefined : { printValue }));
  }
  // XMP follows other metadata so the established last-match selection prefers it.
  for (const packet of packets) readJpegXmp(packet, resources, add);
}

export function readJpegXmp(packet: Uint8Array, resources: Resources, add: AddJpegTag): void {
  resources.admit("decoded", packet.length * 2);
  resources.admit("retained", packet.length * 4);
  const encoding = packet[0] === 0xfe && packet[1] === 0xff || packet[0] === 0 && packet[1] === 60 ? "utf-16be"
    : packet[0] === 0xff && packet[1] === 0xfe || packet[0] === 60 && packet[1] === 0 ? "utf-16le" : "utf-8";
  const xml = new TextDecoder(encoding).decode(packet);
  add("XMP", `(Binary data ${packet.length} bytes, use -b option to extract)`, "XMP", 0, { raw: packet, binary: true });
  for (const tag of inspectXmp([xml], resources)) add(tag.name, tag.value, tag.group, tag.offset, tag.listValues ? { listValues: tag.listValues } : undefined);
}

/** FotoStation records end with a big-endian tag, total size and signature. */
export function fotoStationSize(footer: Uint8Array, available: number): number {
  if (footer.length !== 10) return 0;
  const view = new DataView(footer.buffer, footer.byteOffset, footer.length);
  if (view.getUint32(6) !== 0xa1b2c3d4) return 0;
  const size = view.getUint32(2);
  return size >= 10 && size <= available ? size : 0;
}

// CanonVRD has a 28-byte header and 64-byte footer. The footer's big-endian
// length excludes both; its final FF D9 is not the image's end marker.
export function canonVrdSize(footer: Uint8Array, available: number): number {
  if (footer.length !== 64) return 0;
  const signature = "CANON OPTIONAL DATA\0";
  for (let i = 0; i < signature.length; i++) if (footer[i] !== signature.charCodeAt(i)) return 0;
  const size = new DataView(footer.buffer, footer.byteOffset, footer.length).getUint32(20) + 92;
  return size < 0x80000000 && size <= available ? size : 0;
}

export function readCanonVrd(bytes: Uint8Array, minimum: number, resources: Resources, add: AddJpegTag): void {
  resources.admit("work", 64);
  const size = canonVrdSize(bytes.subarray(-64), bytes.length - minimum);
  if (!size) return;
  const start = bytes.length - size;
  const signature = "CANON OPTIONAL DATA\0";
  for (let i = 0; i < signature.length; i++) if (bytes[start + i] !== signature.charCodeAt(i)) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  // DR4 uses the same wrapper, but is a different binary tag in ExifTool.
  const end = bytes.length - 64;
  for (let offset = start + 28; offset + 8 <= end;) {
    resources.admit("work", 8);
    if (view.getUint32(offset) === 0xffff00f7) return;
    const length = view.getUint32(offset + 4);
    offset += 8;
    if (length > end - offset) break;
    offset += length;
  }
  add("CanonVRD", `(Binary data ${size} bytes, use -b option to extract)`, "File", start,
    { raw: bytes.subarray(start), binary: true });
}

export function readFotoStation(bytes: Uint8Array, minimum: number, resources: Resources, add: AddJpegTag): void {
  let end = bytes.length, instance = 2;
  while (end - minimum >= 10) {
    resources.admit("work", 10);
    const footer = bytes.subarray(end - 10, end);
    const size = fotoStationSize(footer, end - minimum);
    if (!size) break;
    if (footer[0] === 0 && footer[1] === 1) {
      readIptc(bytes.subarray(end - size, end - 10), end - size, resources, add, "IPTC" + instance++);
    }
    end -= size;
  }
}

export function readIptc(bytes: Uint8Array, absolute: number, resources: Resources, add: AddJpegTag, group = "IPTC"): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const fields: { record: number; id: number; start: number; raw: Uint8Array }[] = [];
  let cursor = 0, utf8 = false;
  while (cursor < bytes.length) {
    resources.admit("work", 16);
    if (bytes[cursor] === 0 && bytes.subarray(cursor).every(byte => byte === 0)) break;
    if (cursor + 5 > bytes.length || bytes[cursor] !== 0x1c) throw new Error("Invalid IPTC dataset");
    const record = bytes[cursor + 1]!, id = bytes[cursor + 2]!;
    let length = view.getUint16(cursor + 3); cursor += 5;
    if (length & 0x8000) {
      const width = length & 0x7fff;
      if (!width || width > 4 || width > bytes.length - cursor) throw new Error("Invalid IPTC extended length");
      length = 0;
      for (let i = 0; i < width; i++) length = length * 256 + bytes[cursor++]!;
    }
    if (length > bytes.length - cursor) throw new Error("Truncated IPTC dataset");
    const raw = bytes.subarray(cursor, cursor + length);
    if (record === 1 && id === 90) utf8 = raw.length === 3 && raw[0] === 27 && raw[1] === 37 && raw[2] === 71;
    resources.admit("retained", 128);
    fields.push({ record, id, start: cursor, raw });
    cursor += length;
  }
  const values = new Map<string, { values: string[]; offset: number }>();
  for (const field of fields) {
    const name = field.record === 2 ? iptcTags[field.id] : undefined;
    if (!name) continue;
    resources.admit("decoded", field.raw.length * 2);
    resources.admit("retained", field.raw.length * 8 + 128);
    resources.admit("work", field.raw.length * 4);
    let value = field.id === 0 && field.raw.length === 2 ? String(field.raw[0]! * 256 + field.raw[1]!) : new TextDecoder(utf8 ? "utf-8" : "latin1").decode(field.raw);
    // IPTC uses ExifDate/ExifTime ValueConv, including for numeric output (-n).
    if ([30, 37, 47, 55, 62].includes(field.id)) {
      value = value.replace(/\0$/, "").replace(/(\d{4})\D*(\d{2})\D*(\d{2})$/, "$1:$2:$3");
    } else if ([35, 38, 60, 63].includes(field.id)) {
      value = value.replaceAll(" ", ":").replace(/\0$/, "")
        .replace(/^(\d{2})(\d{2})(\d{2})/, "$1:$2:$3").replace(/([+-]\d{2})(\d{2})\s*$/, "$1:$2");
    }
    const existing = values.get(name);
    if (existing) existing.values.push(value);
    else values.set(name, { values: [value], offset: absolute + field.start });
  }
  for (const [name, field] of values) add(name, field.values.join(", "), group, field.offset, field.values.length > 1 ? { listValues: field.values } : undefined);
}
