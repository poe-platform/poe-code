import { readCanonVrd } from "./canon-vrd.js";
import { mpfImages } from "./jpeg-mpf.js";
import { readPhotoMechanic } from "./photo-mechanic.js";
import { exiftoolRegistry } from "./registry.js";
import { rewriteExif as editExif, tiffWriteTags } from "./tiff.js";
import { editScalar } from "./shifts.js";
import { readFotoStation, readJpegApp } from "./jpeg-app.js";
import { readAfcp } from "./jpeg-afcp.js";
import { inspectExif, type AddJpegTag } from "./jpeg-exif.js";
import type { MetadataTag, TagAssignment } from "./png.js";
import { Resources, type EngineOptions } from "./resources.js";
import { editXmp } from "./xmp.js";

export const jpegWriteTags: Readonly<Record<string, number>> = Object.freeze({ Title: -2, Comment: -1, ThumbnailImage: 0x0201, ...tiffWriteTags });
const xmpSignature = "http://ns.adobe.com/xap/1.0/\0";
const encodingProcesses: Readonly<Record<number, string>> = {
  0xc0: "Baseline DCT, Huffman coding",
  0xc1: "Extended sequential DCT, Huffman coding",
  0xc2: "Progressive DCT, Huffman coding",
  0xc3: "Lossless, Huffman coding",
  0xc5: "Sequential DCT, differential Huffman coding",
  0xc6: "Progressive DCT, differential Huffman coding",
  0xc7: "Lossless, Differential Huffman coding",
  0xc9: "Extended sequential DCT, arithmetic coding",
  0xca: "Progressive DCT, arithmetic coding",
  0xcb: "Lossless, arithmetic coding",
  0xcd: "Sequential DCT, differential arithmetic coding",
  0xce: "Progressive DCT, differential arithmetic coding",
  0xcf: "Lossless, differential arithmetic coding",
};
const samplingLabels: Readonly<Record<string, string>> = {
  "1 1": "YCbCr4:4:4", "2 1": "YCbCr4:2:2", "2 2": "YCbCr4:2:0", "4 1": "YCbCr4:1:1",
  "4 2": "YCbCr4:1:0", "1 2": "YCbCr4:4:0", "1 4": "YCbCr4:4:1", "2 4": "YCbCr4:2:1",
};
const spiffColorSpaces: Readonly<Record<number, string>> = {
  0: "Bi-level", 1: "YCbCr, ITU-R BT 709, video", 2: "No color space specified",
  3: "YCbCr, ITU-R BT 601-1, RGB", 4: "YCbCr, ITU-R BT 601-1, video",
  8: "Gray-scale", 9: "PhotoYCC", 10: "RGB", 11: "CMY", 12: "CMYK", 13: "YCCK", 14: "CIELab",
};
const spiffCompressions: Readonly<Record<number, string>> = {
  0: "Uncompressed, interleaved, 8 bits per sample", 1: "Modified Huffman",
  2: "Modified READ", 3: "Modified Modified READ", 4: "JBIG", 5: "JPEG",
};
interface Segment { marker: number; start: number; end: number; payload: Uint8Array }
function hasValidEoiAfterSos(bytes: Uint8Array, sosEnd: number): boolean {
  let trimmedLen = bytes.length;
  while (trimmedLen > sosEnd + 2 && bytes[trimmedLen - 1] === 0) {
    trimmedLen--;
  }
  if (trimmedLen >= sosEnd + 2 && bytes[trimmedLen - 2] === 255 && bytes[trimmedLen - 1] === 217) {
    return true;
  }
  for (let i = sosEnd; i + 1 < bytes.length; i++) {
    if (bytes[i] === 255 && bytes[i + 1] === 217) {
      return true;
    }
  }
  return false;
}
export function segments(bytes: Uint8Array, resources: Resources): Segment[] {
  resources.admit("work", bytes.length * 8);
  resources.admit("retained", bytes.length * 4);
  if (bytes[0] !== 255 || bytes[1] !== 216) throw new Error("Invalid JPEG signature");
  const result: Segment[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let position = 2;
  while (position < bytes.length) {
    resources.signal.throwIfAborted();
    const start = position;
    if (bytes[position++] !== 255) throw new Error("Invalid JPEG marker");
    while (bytes[position] === 255) position++;
    const marker = bytes[position++];
    if (marker === undefined || marker === 0) throw new Error("Invalid JPEG marker");
    if (marker === 217) { result.push({ marker, start, end: position, payload: bytes.subarray(position, position) }); return result; }
    if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
    if (position + 2 > bytes.length) throw new Error("Truncated JPEG segment");
    const size = view.getUint16(position);
    if (size < 2 || size > bytes.length - position) throw new Error("Truncated JPEG segment");
    const end = position + size;
    resources.admit("retained", 128);
    result.push({ marker, start, end, payload: bytes.subarray(position + 2, end) });
    // Entropy data and subsequent progressive scans stay opaque and byte-exact.
    if (marker === 218) {
      if (!hasValidEoiAfterSos(bytes, end)) throw new Error("JPEG missing EOI");
      return result;
    }
    position = end;
  }
  throw new Error("JPEG missing EOI");
}
export function isExif(segment: Segment): boolean {
  const p = segment.payload;
  return segment.marker === 225 && p[0] === 69 && p[1] === 120 && p[2] === 105 && p[3] === 102 && p[4] === 0 && p[5] === 0;
}
function isAdobe(segment: Segment): boolean {
  const p = segment.payload;
  return segment.marker === 238 && p[0] === 65 && p[1] === 100 && p[2] === 111 && p[3] === 98 && p[4] === 101;
}
function isXmp(segment: Segment): boolean {
  if (segment.marker !== 225 || segment.payload.length < xmpSignature.length) return false;
  for (let i = 0; i < xmpSignature.length; i++) if (segment.payload[i] !== xmpSignature.charCodeAt(i)) return false;
  return true;
}
export function inspectJpeg(input: Uint8Array, options: EngineOptions | Resources, composite = true, verboseFile?: string, unknown = false, extractEmbedded = false): { readonly tags: readonly MetadataTag[]; readonly verbose: string } {
  const resources = options instanceof Resources ? options : new Resources(options);
  // Command acquisition already admits input into shared resources.
  if (!(options instanceof Resources)) resources.admit("input", input.length);
  const parts = segments(input, resources);
  const lines: string[] = [];
  let traceLength = 0;
  const verbose = verboseFile === undefined ? undefined : (line: string): void => {
    resources.admit("work", line.length * 2);
    resources.admit("decoded", line.length * 2);
    resources.admit("retained", line.length * 4 + 128);
    traceLength += line.length;
    lines.push(line);
  };
  if (verbose && verboseFile !== undefined) {
    resources.admit("work", verboseFile.length + 256);
    resources.admit("retained", verboseFile.length * 4 + 1024);
    verbose("  ExifToolVersion = " + exiftoolRegistry.source.version + "\n");
    if (verboseFile !== "-") {
      const slash = verboseFile.lastIndexOf("/");
      verbose("  FileName = " + verboseFile.slice(slash + 1) + "\n  Directory = " + (slash < 0 ? "." : verboseFile.slice(0, slash) || "/") + "\n");
    }
    verbose("  FileSize = " + input.length + "\n  FileType = JPEG\n  FileTypeExtension = JPG\n  MIMEType = image/jpeg\n");
  }
  const tags: MetadataTag[] = [];
  const instances = new Map<string, number>();
  let traceTags = false;
  const add: AddJpegTag = (name, value, group, offset, details) => {
    resources.admit("decoded", (value.length + (details?.printValue?.length ?? 0)) * 2);
    resources.admit("retained", (value.length + (details?.printValue?.length ?? 0)) * 8 + 256);
    if (traceTags && group !== "Composite") verbose?.("  " + name + " = " + value.split("\0")[0] + "\n");
    const instance = instances.get(name) ?? 0;
    instances.set(name, instance + 1);
    tags.push({ name, rawName: name, chunkType: "JPEG", index: tags.length, group, instance, offset, value, raw: details?.raw ?? new TextEncoder().encode(value), ...details });
  };
  add("FileType", "JPEG", "File", 0); add("MIMEType", "image/jpeg", "File", 0);
  // Selection prefers the last matching tag, so EXIF must follow JFIF regardless of segment order.
  for (const part of parts) {
    const p = part.payload;
    if (part.marker !== 224 || p.length < 14 || p[0] !== 74 || p[1] !== 70 || p[2] !== 73 || p[3] !== 70 || p[4] !== 0) continue;
    add("JFIFVersion", `${p[5]} ${p[6]}`, "JFIF", part.start + 9, {
      printValue: `${p[5]}.${String(p[6]).padStart(2, "0")}`,
    });
    add("ResolutionUnit", String(p[7]), "JFIF", part.start + 11);
    add("XResolution", String(p[8]! * 256 + p[9]!), "JFIF", part.start + 12);
    add("YResolution", String(p[10]! * 256 + p[11]!), "JFIF", part.start + 14);
  }
  for (const part of parts) {
    const encodingProcess = encodingProcesses[part.marker];
    if (verbose) {
      const marker = part.marker;
      const label = marker >= 224 && marker <= 239 ? "APP" + (marker - 224)
        : marker === 254 ? "COM" : marker === 219 ? "DQT" : marker === 196 ? "DHT"
        : encodingProcess !== undefined ? "SOF" + (marker - 192)
        : marker === 218 ? "SOS" : marker === 217 ? "EOI" : "0x" + marker.toString(16);
      verbose("JPEG " + label + (marker === 218 || marker === 217 ? "" : " (" + part.payload.length + " bytes):") + "\n");
      if (marker === 224 && part.payload.length >= 14 && part.payload[0] === 74 && part.payload[1] === 70 && part.payload[2] === 73 && part.payload[3] === 70 && part.payload[4] === 0) {
        verbose("  + [BinaryData directory, " + (part.payload.length - 5) + " bytes]\n");
        resources.admit("work", tags.length);
        for (const tag of tags) if (tag.group === "JFIF" && tag.offset >= part.start && tag.offset < part.end) verbose("  | " + tag.name + " = " + tag.value + "\n");
        verbose("  | ThumbnailWidth = " + part.payload[12] + "\n  | ThumbnailHeight = " + part.payload[13] + "\n");
      }
    }
    traceTags = verbose !== undefined;
    const p = part.payload;
    if (part.marker === 232 && p[0] === 83 && p[1] === 80 && p[2] === 73 && p[3] === 70 && p[4] === 70 && p[5] === 0 && p[6] === 1 && p[7] === 2) {
      // ExifTool's SPIFF 1.2 sample has two extra bytes before the dimensions.
      if (p.length < 32) throw new Error("Truncated SPIFF header");
      resources.admit("work", 32);
      // Admit numeric strings and unknown byte labels before constructing them.
      resources.admit("decoded", 116);
      resources.admit("retained", 116);
      const view = new DataView(p.buffer, p.byteOffset, p.length);
      const offset = part.end - p.length;
      add("ColorComponents", String(p[9]), "SPIFF", offset + 9);
      add("ImageHeight", String(view.getUint32(12)), "SPIFF", offset + 12);
      add("ImageWidth", String(view.getUint32(16)), "SPIFF", offset + 16);
      add("ColorSpace", String(p[20]), "SPIFF", offset + 20, {
        printValue: spiffColorSpaces[p[20]!] ?? `Unknown (${p[20]})`,
      });
      add("BitsPerSample", String(p[21]), "SPIFF", offset + 21);
      add("Compression", String(p[22]), "SPIFF", offset + 22, {
        printValue: spiffCompressions[p[22]!] ?? `Unknown (${p[22]})`,
      });
      // Two uint32 values, one byte, and its possible unknown-unit label.
      resources.admit("decoded", 72);
      resources.admit("retained", 72);
      add("ResolutionUnit", String(p[23]), "SPIFF", offset + 23, {
        printValue: ["None", "inches", "cm"][p[23]!] ?? `Unknown (${p[23]})`,
      });
      add("YResolution", String(view.getUint32(24)), "SPIFF", offset + 24);
      add("XResolution", String(view.getUint32(28)), "SPIFF", offset + 28);
    }
    if (encodingProcess !== undefined) {
      if (part.payload.length < 6) throw new Error("Truncated JPEG frame");
      const height = part.payload[1]! * 256 + part.payload[2]!;
      const width = part.payload[3]! * 256 + part.payload[4]!;
      if (!width || !height) throw new Error("Invalid JPEG dimensions");
      add("ImageWidth", String(width), "File", part.start); add("ImageHeight", String(height), "File", part.start);
      add("EncodingProcess", String(part.marker - 0xc0), "File", part.start, { printValue: encodingProcess });
      add("BitsPerSample", String(part.payload[0]), "File", part.start);
      add("ColorComponents", String(part.payload[5]), "File", part.start);
      if (composite) add("ImageSize", width + " " + height, "Composite", part.start, { printValue: width + "x" + height });
      if (part.payload[5] === 3 && part.payload.length >= 15) {
        const horizontal = [7, 10, 13].map(offset => part.payload[offset]! >> 4);
        const vertical = [7, 10, 13].map(offset => part.payload[offset]! & 15);
        const hmin = Math.min(...horizontal), vmin = Math.min(...vertical);
        if (hmin && vmin) {
          const value = `${Math.max(...horizontal) / hmin} ${Math.max(...vertical) / vmin}`;
          add("YCbCrSubSampling", value, "File", part.start, {
            printValue: `${samplingLabels[value] ?? "Unknown"} (${value})`,
          });
        }
      }
    }
    if (isAdobe(part) && part.payload.length >= 12) {
      const value = part.payload[11]!;
      add("ColorTransform", String(value), "Adobe", part.end - part.payload.length + 11, {
        printValue: ["Unknown (RGB or CMYK)", "YCbCr", "YCCK"][value] ?? `Unknown (${value})`,
      });
    }
    if (isAdobe(part) && part.payload.length >= 12) {
      resources.admit("work", 32);
      resources.admit("retained", 512);
      const view = new DataView(part.payload.buffer, part.payload.byteOffset, part.payload.length);
      for (let index = 0; index < 2; index++) {
        const offset = 7 + index * 2;
        const value = view.getUint16(offset);
        const labels: string[] = [];
        for (let bit = 0; bit < 16; bit++) {
          if (value & (1 << bit)) labels.push(index === 0 && bit === 15 ? "Encoded with Blend=1 downsampling" : `[${bit}]`);
        }
        add(`APP14Flags${index}`, String(value), "Adobe", part.end - part.payload.length + offset, {
          printValue: labels.join(", ") || "(none)",
        });
      }
    }
    if (part.marker === 254) {
      // UTF-8 can produce one UTF-16 code unit per byte, including invalid bytes.
      resources.admit("decoded", part.payload.length * 2);
      resources.admit("retained", part.payload.length * 2);
      resources.admit("work", part.payload.length);
      add("Comment", new TextDecoder().decode(part.payload), "File", part.start);
    }
    if (isAdobe(part) && part.payload.length >= 7) {
      add("DCTEncodeVersion", String(part.payload[5]! * 256 + part.payload[6]!), "Adobe", part.end - part.payload.length + 5);
    }
    if (!isExif(part)) continue;
    traceTags = false;
    verbose?.("  ExifByteOrder = " + (part.payload[6] === 73 ? "II" : "MM") + "\n");
    inspectExif(part.payload.subarray(6), resources, add, part.start + 10, verbose, undefined, unknown);
  }
  traceTags = false;
  readJpegApp(parts, resources, add);
  const trailerStart = parts[parts.length - 1]!.end;
  readCanonVrd(input, trailerStart, resources, add);
  readPhotoMechanic(input.subarray(trailerStart), trailerStart, resources, add);
  readAfcp(input, resources, add);
  readFotoStation(input, parts.at(-1)!.end, resources, add);
  if (extractEmbedded) for (const part of parts) {
    const p = part.payload;
    if (part.marker !== 226 || p[0] !== 77 || p[1] !== 80 || p[2] !== 70 || p[3] !== 0) continue;
    for (const image of mpfImages(input, p.subarray(4), part.end - p.length + 4, resources)) {
      // Do not follow nested indexes: the top-level MP index owns these images.
      const embedded = inspectJpeg(input.subarray(image.start, image.end), resources, composite, undefined, unknown);
      resources.admit("work", embedded.tags.length);
      resources.admit("retained", embedded.tags.length * 512);
      for (const tag of embedded.tags) tags.push({ ...tag, document: image.document, offset: image.start + tag.offset });
    }
  }
  resources.admit("retained", traceLength * 2);
  return { tags, verbose: lines.join("") };
}
export function editJpeg(input: Uint8Array, assignments: readonly TagAssignment[], options: EngineOptions | Resources): Uint8Array {
  const resources = options instanceof Resources ? options : new Resources(options);
  // Command acquisition already admits input into shared resources.
  if (!(options instanceof Resources)) resources.admit("input", input.length);
  const parts = segments(input, resources);
  const all = assignments.length === 1 && assignments[0]!.name.toLowerCase() === "all" && assignments[0]!.operation === "set" && assignments[0]!.value === "";
  const exif = parts.filter(isExif);
  const writesExif = assignments.some(assignment => !["comment", "title"].includes(assignment.name.toLowerCase()));
  if (!all && writesExif && exif.length > 1) throw new Error("Multiple EXIF directories not yet supported for writes");
  let rewriteExif = false;
  let replacement = new Uint8Array(0);
  let comment: Uint8Array | undefined;
  let xmp: Uint8Array | undefined;
  if (!all) {
    const titles = assignments.filter(assignment => assignment.name.toLowerCase() === "title");
    if (titles.length) {
      const packets = parts.filter(isXmp);
      if (packets.length > 1) throw new Error("Multiple XMP packets not yet supported for writes");
      // An absent title deletion must not introduce an empty metadata packet.
      if (packets.length || titles.some(assignment => assignment.value || assignment.operation !== "set")) {
        resources.admit("retained", 512);
        const packet = editXmp(packets[0]?.payload.subarray(xmpSignature.length)
          ?? new TextEncoder().encode('<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description/></r:RDF></x:xmpmeta>'), titles, resources);
        const length = xmpSignature.length + packet.length;
        if (length > 65533) throw new Error("XMP segment too large");
        resources.admit("retained", length + 4);
        resources.admit("work", length + 4);
        xmp = new Uint8Array(length + 4);
        xmp.set([255,225,(length + 2) >>> 8,(length + 2) & 255]);
        for (let i = 0; i < xmpSignature.length; i++) xmp[i + 4] = xmpSignature.charCodeAt(i);
        xmp.set(packet, 4 + xmpSignature.length);
      }
    }
    const changes = new Map<number, Pick<TagAssignment, "value" | "numeric">>();
    const current = new Map<number, string>();
    if (assignments.some(a => a.operation !== "set")) {
      if (exif[0]) inspectExif(exif[0].payload.subarray(6), resources, (name, value) => { if (jpegWriteTags[name] !== undefined) current.set(jpegWriteTags[name]!, value); });
      for (const part of parts) if (part.marker === 254) {
        resources.admit("decoded", part.payload.length * 2);
        resources.admit("retained", part.payload.length * 2);
        resources.admit("work", part.payload.length);
        current.set(-1, new TextDecoder().decode(part.payload));
      }
    }
    for (const assignment of assignments) {
      if (assignment.name.toLowerCase() === "title") continue;
      const name = Object.keys(jpegWriteTags).find(name => name.toLowerCase() === assignment.name.toLowerCase());
      if (!name) throw new Error("Tag write not yet supported: " + assignment.name);
      if (name === "ThumbnailImage" && (assignment.operation !== "set" || assignment.value !== "")) throw new Error("ThumbnailImage only supports deletion");
      if (assignment.value.includes("\0")) throw new Error("EXIF text cannot contain NUL");
      resources.admit("decoded", assignment.value.length * 2);
      resources.admit("retained", assignment.value.length * 8 + 256);
      const tag = jpegWriteTags[name]!;
      const before = current.get(tag);
      const value = editScalar(before, { ...assignment, name });
      if (assignment.operation !== "set" && before === value) continue;
      if (value === undefined) current.delete(tag); else current.set(tag, value);
      if (name === "Comment") {
        const data = new TextEncoder().encode(value ?? "");
        if (data.length > 65533) throw new Error("Comment segment too large");
        comment = data.length ? new Uint8Array(data.length + 4) : new Uint8Array(0);
        if (data.length) {
          comment.set([255,254,(data.length + 2) >>> 8,(data.length + 2) & 255]);
          comment.set(data, 4);
        }
      } else changes.set(tag, { value: value ?? "", numeric: assignment.numeric === true });
    }
    if (changes.size) {
      rewriteExif = true;
      const bytes = editExif(exif[0]?.payload.subarray(6) ?? new Uint8Array([73,73,42,0,8,0,0,0,0,0,0,0,0,0]), changes, resources, true);
      const length = bytes.length;
      replacement = new Uint8Array(length + 10);
      replacement.set([255,225,(length + 8) >>> 8,(length + 8) & 255,69,120,105,102,0,0]); replacement.set(bytes, 10);
    }
  }
  for (const segment of [comment, xmp]) {
    if (segment === undefined) continue;
    resources.admit("retained", replacement.length + segment.length);
    resources.admit("work", replacement.length + segment.length);
    const combined = new Uint8Array(replacement.length + segment.length);
    combined.set(replacement); combined.set(segment, replacement.length); replacement = combined;
  }
  // Adobe APP14 controls color interpretation and survives ExifTool's -all=.
  const removed = parts.filter(part => all
    ? (part.marker >= 225 && part.marker <= 239 && !isAdobe(part)) || part.marker === 254
    : (rewriteExif && isExif(part)) || (comment !== undefined && part.marker === 254) || (xmp !== undefined && isXmp(part)));
  const size = input.length - removed.reduce((sum, p) => sum + p.end - p.start, 0) + replacement.length;
  resources.admit("output", size); resources.admit("retained", size); resources.admit("work", size);
  const result = new Uint8Array(size);
  result.set(input.subarray(0, 2)); result.set(replacement, 2);
  let cursor = 2 + replacement.length, start = 2;
  for (const part of removed) { const chunk = input.subarray(start, part.start); result.set(chunk, cursor); cursor += chunk.length; start = part.end; }
  result.set(input.subarray(start), cursor);
  return result;
}

export function createExv(assignments: readonly TagAssignment[], resources: Resources): Uint8Array {
  // EXV uses JPEG metadata segments after its seven-byte Exiv2 signature.
  // New EXIF uses big endian and the default YCbCrPositioning (Centered).
  resources.admit("retained", 40);
  const jpeg = editJpeg(new Uint8Array([
    255,216,255,225,0,34,69,120,105,102,0,0,
    77,77,0,42,0,0,0,8,0,1,
    2,19,0,3,0,0,0,1,0,1,0,0,0,0,0,0,255,217,
  ]), assignments, resources);
  resources.admit("output", 5);
  resources.admit("retained", jpeg.length + 5);
  resources.admit("work", jpeg.length + 5);
  const result = new Uint8Array(jpeg.length + 5);
  result.set([255,1,69,120,105,118,50]);
  result.set(jpeg.subarray(2), 7);
  return result;
}
