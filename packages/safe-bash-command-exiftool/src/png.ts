import { createByteCodec, transformBytes } from "@poe-code/compression";
import { inspectExif, type AddJpegTag } from "./jpeg-exif.js";
import { rewriteExif } from "./tiff.js";
import { inspectXmp } from "./xmp.js";
import { inspectIcc } from "./icc.js";
import { crc32 as checksum } from "safe-bash-checksum-engine/crc32";
import { Resources, type EngineOptions } from "./resources.js";
import { exiftoolRegistry } from "./registry.js";
import { editScalar, isNumericShift } from "./shifts.js";

export interface MetadataTag {
  readonly fileGroup?: "File1" | "File2";
  /** This selected occurrence bypasses print conversion (-Tag#). */
  readonly numeric?: boolean;
  readonly id?: number;
  readonly binary?: boolean;
  readonly printValue?: string;
  readonly listValues?: readonly string[];
  readonly structValue?: Readonly<Record<string, string>>;
  readonly name: string;
  readonly rawName: string;
  readonly chunkType: string;
  readonly index: number;
  readonly group: string;
  /** MP image number; absent for the main document. */
  readonly document?: number;
  readonly instance: number;
  readonly offset: number;
  readonly value: string;
  readonly raw: Uint8Array;
}
export interface TagAssignment {
  /** Bypass print conversion when writing this value. */
  readonly numeric?: boolean;
  readonly name: string;
  readonly operation: "set" | "remove" | "add";
  readonly value: string;
}
interface Chunk { readonly type: string; readonly bytes: Uint8Array; readonly tag?: MetadataTag }
const metadataChunks = ["tEXt", "zTXt", "iTXt", "tIME", "eXIf", "iCCP"];
const renderingChunks = ["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "bKGD", "pHYs", "sBIT", "sPLT", "hIST"];
const signature = new Uint8Array([137,80,78,71,13,10,26,10]);
const bitDepths: Readonly<Record<number, readonly number[]>> = Object.freeze({
  0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16],
});

/** Qualified fixed-width timestamp policy; no host clock or timezone conversion. */
function encodePngTime(value: string, resources: Resources): Uint8Array {
  resources.admit("work", value.length * 2 + 32);
  const invalid = (): never => { throw new Error("PNG timestamp syntax/range not yet supported"); };
  const decimal = (start: number, end: number): number => {
    let number = 0;
    for (let index = start; index < end; index++) {
      const digit = value.charCodeAt(index) - 48;
      if (!(digit >= 0 && digit <= 9)) invalid();
      number = number * 10 + digit;
    }
    return number;
  };
  if (value.length < 19 || ![":", "-"].includes(value[4]!) || value[7] !== value[4] ||
    ![" ", "T"].includes(value[10]!) || value[13] !== ":" || value[16] !== ":") invalid();
  const year = decimal(0, 4), month = decimal(5, 7), day = decimal(8, 10);
  const hour = decimal(11, 13), minute = decimal(14, 16), second = decimal(17, 19);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) invalid();
  let index = 19;
  if (value[index] === ".") {
    const start = ++index;
    while (index < value.length && value.charCodeAt(index) >= 48 && value.charCodeAt(index) <= 57) index++;
    if (start === index) invalid();
  }
  if (value[index] === "Z") index++;
  else if (value[index] === "+" || value[index] === "-") {
    if (value.length - index !== 6 || value[index + 3] !== ":" || decimal(index + 1, index + 3) > 23 || decimal(index + 4, index + 6) > 59) invalid();
    index += 6;
  }
  if (index !== value.length) invalid();
  // Native tIME ValueConvInv stores local fields, discarding fractions/offset.
  resources.admit("retained", 26);
  return new Uint8Array([year >>> 8, year & 255, month, day, hour, minute, second]);
}

function pngChecksum(bytes: Uint8Array, checkBudget?: () => void): number {
  let value = 0;
  for (let offset = 0; offset < bytes.length; offset += 65536) {
    checkBudget?.();
    value = checksum(bytes.subarray(offset, offset + 65536), value);
  }
  return value;
}

/** Chunk constructor has its own explicit extent bound for SDK callers. */
export function pngChunk(type: string, data: Uint8Array, maxBytes = Infinity, checkBudget?: () => void): Uint8Array {
  checkBudget?.();
  if ((maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) || data.length > 0x7fffffff || data.length + 12 > maxBytes) throw new RangeError("PNG output budget exceeded");
  if (type.length !== 4 || [...type].some(character => !((character >= "A" && character <= "Z") || (character >= "a" && character <= "z")))) throw new TypeError("Invalid PNG chunk type");
  const bytes = new Uint8Array(data.length + 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  for (let index = 0; index < 4; index++) bytes[index + 4] = type.charCodeAt(index);
  bytes.set(data, 8);
  view.setUint32(bytes.length - 4, pngChecksum(bytes.subarray(4, bytes.length - 4), checkBudget));
  return bytes;
}

function inflateMetadata(input: Uint8Array, resources: Resources): Uint8Array {
  // Bound decoder scratch space and each output allocation before decoding.
  resources.admit("retained", 65536);
  const codec = createByteCodec({ direction: "decode", format: "zlib", chunkSize: 4096 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    const iterator = codec.push(input, true);
    while (true) {
      resources.admit("retained", 4096 + 64);
      resources.admit("work", 4096);
      const step = iterator.next();
      if (step.done) break;
      resources.admit("decoded", step.value.length);
      chunks.push(step.value);
      size += step.value.length;
    }
    resources.admit("retained", size);
    resources.admit("work", size);
    const result = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
    return result;
  } finally { codec.close(); }
}

function parse(input: Uint8Array, resources: Resources, stripMetadata = false, composite = true, fast = false): { chunks: Chunk[]; tags: MetadataTag[] } {
  resources.admit("retained", input.length);
  resources.admit("work", input.length * 10);
  const bytes = new Uint8Array(input);
  if (bytes.length < 8 || signature.some((byte, index) => bytes[index] !== byte)) throw new Error("Not a PNG file");
  const view = new DataView(bytes.buffer);
  const chunks: Chunk[] = [];
  const tags: MetadataTag[] = [];
  const instances = new Map<string, number>();
  let offset = 8;
  let ended = false;
  let imageData = false;
  while (offset < bytes.length) {
    resources.signal.throwIfAborted();
    resources.admit("retained", 128);
    if (ended) {
      chunks.push({ type: "Trailer", bytes: bytes.subarray(offset) });
      break;
    }
    if (bytes.length - offset < 8) throw new Error("PNG truncated chunk");
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (offset === 8 && type !== "IHDR") throw new Error("PNG missing initial IHDR");
    if (fast && type === "IDAT") return { chunks, tags };
    if (bytes.length - offset < 12) throw new Error("PNG truncated chunk");
    const size = view.getUint32(offset);
    if (size > bytes.length - offset - 12) throw new Error("PNG truncated chunk data");
    const end = offset + size + 12;
    if (pngChecksum(bytes.subarray(offset + 4, end - 4), resources.checkBudget) !== view.getUint32(end - 4)) throw new Error("PNG CRC mismatch");
    const data = bytes.subarray(offset + 8, end - 4);
    if (type === "IHDR") {
      if (offset !== 8 || size !== 13) throw new Error("Invalid PNG IHDR");
      const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
      if (!header.getUint32(0) || !header.getUint32(4) || header.getUint32(0) > 0x7fffffff || header.getUint32(4) > 0x7fffffff) throw new Error("Invalid PNG dimensions");
      if (!bitDepths[data[9]!]?.includes(data[8]!) || data[10] !== 0 || data[11] !== 0 || data[12]! > 1) throw new Error("Invalid PNG IHDR encoding fields");
      resources.admit("decoded", 20);
      resources.admit("retained", 256);
      resources.admit("work", 64);
      tags.push(Object.freeze({ name: "ImageWidth", rawName: "ImageWidth", chunkType: type,
        index: chunks.length, group: "PNG", instance: 0, offset: offset + 8,
        value: String(header.getUint32(0)), raw: new Uint8Array(data.subarray(0, 4)) }));
      const fields = { ImageHeight: String(header.getUint32(4)), BitDepth: String(data[8]),
        ColorType: String(data[9]),
        FileType: "PNG", MIMEType: "image/png", ...(composite ? { ImageSize: header.getUint32(0) + " " + header.getUint32(4) } : {}) };
      for (const [name, value] of Object.entries(fields)) {
        const printValue = name === "ColorType"
          ? ({ 0: "Grayscale", 2: "RGB", 3: "Palette", 4: "Grayscale with Alpha", 6: "RGB with Alpha" } as Record<number, string>)[data[9]!]
          : name === "ImageSize" ? header.getUint32(0) + "x" + header.getUint32(4) : undefined;
        resources.admit("decoded", (value.length + (printValue?.length ?? 0)) * 2);
        resources.admit("retained", (value.length + (printValue?.length ?? 0)) * 8 + 256);
        tags.push(Object.freeze({ name, rawName: name, chunkType: type, index: chunks.length,
          group: name === "ImageSize" ? "Composite" : "PNG", instance: 0, offset: offset + 8, value, ...(printValue === undefined ? {} : { printValue }), raw: new TextEncoder().encode(value) }));
      }
      // Three byte values, their labels and owned tag records; no pixel decoding.
      resources.admit("decoded", 96);
      resources.admit("retained", 1280);
      resources.admit("work", 128);
      for (const [name, position, printValue] of [
        ["Compression", 10, "Deflate/Inflate"],
        ["Filter", 11, "Adaptive"],
        ["Interlace", 12, data[12] === 0 ? "Noninterlaced" : "Adam7 Interlace"],
      ] as const) {
        tags.push(Object.freeze({ name, rawName: name, chunkType: type, index: chunks.length,
          group: "PNG", instance: 0, id: position, offset: offset + 8 + position,
          value: String(data[position]), printValue, raw: data.slice(position, position + 1) }));
      }
    }
    if (type === "IDAT") imageData = true;
    if (type === "IEND" && !imageData) throw new Error("PNG missing IDAT");
    if (stripMetadata && metadataChunks.includes(type)) {
      chunks.push({ type, bytes: bytes.subarray(offset, end) });
      offset = end;
      continue;
    }
    let tag: MetadataTag | undefined;
    let rawName: string | undefined, name = "", value = "";
    let raw: Uint8Array | undefined;
    let start = 0;
    const add = (name: string, value: string, group: string, position = offset + 8, details?: Parameters<AddJpegTag>[4]): void => {
      const raw = details?.raw ?? new TextEncoder().encode(value);
      resources.admit("decoded", value.length * 2);
      resources.admit("retained", raw.length + value.length * 8 + 256);
      const instance = instances.get(name) ?? 0;
      instances.set(name, instance + 1);
      tags.push(Object.freeze({ name, rawName: name, chunkType: type, index: chunks.length, value, raw: new Uint8Array(raw), instance, offset: position, group, ...details }));
    };
    if (type === "cHRM" && !stripMetadata) {
      if (size !== 32) throw new Error("Invalid PNG cHRM length");
      // Eight uint32 / 100000 values need at most 11 characters each.
      // Admit strings, owned field bytes and tag records before allocation.
      resources.admit("decoded", 176);
      resources.admit("retained", 3072);
      resources.admit("work", 256);
      const chromaticities = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const names = ["WhitePointX", "WhitePointY", "RedX", "RedY", "GreenX", "GreenY", "BlueX", "BlueY"];
      for (const [index, name] of names.entries()) {
        const position = index * 4;
        const value = String(chromaticities.getUint32(position) / 100000);
        const instance = instances.get(name) ?? 0;
        instances.set(name, instance + 1);
        tags.push(Object.freeze({ name, rawName: name, chunkType: type, index: chunks.length,
          group: "PNG-cHRM", instance, id: position, offset: offset + 8 + position, value,
          raw: data.slice(position, position + 4) }));
      }
    }
    if (type === "sCAL") {
      // Bound both variable-width strings and the three owned tag records.
      resources.admit("work", size * 4 + 128);
      const separator = data.indexOf(0, 1);
      if (separator < 2 || separator >= size - 1) throw new Error("Invalid PNG sCAL dimensions");
      resources.admit("decoded", size * 2 + 48);
      resources.admit("retained", size * 9 + 1280);
      for (const [name, position, end] of [
        ["SubjectUnits", 0, 1], ["SubjectPixelWidth", 1, separator], ["SubjectPixelHeight", separator + 1, size],
      ] as const) {
        const value = position === 0 ? String(data[0]) : new TextDecoder().decode(data.subarray(position, end));
        const instance = instances.get(name) ?? 0;
        instances.set(name, instance + 1);
        tags.push(Object.freeze({ name, rawName: name, chunkType: type, index: chunks.length,
          group: "PNG-sCAL", instance, offset: offset + 8 + position, value,
          ...(position === 0 ? { printValue: data[0] === 1 ? "meters" : data[0] === 2 ? "radians" : "Unknown (" + value + ")" } : {}),
          raw: data.slice(position, end) }));
      }
    }
    if (type === "pHYs") {
      if (size !== 9) throw new Error("Invalid PNG pHYs length");
      // Two uint32 strings, a byte string and its label: at most 36 characters.
      // Admit strings, owned field bytes and three tag records before allocation.
      resources.admit("decoded", 72);
      resources.admit("retained", 1280);
      resources.admit("work", 128);
      const physical = new DataView(data.buffer, data.byteOffset, data.byteLength);
      for (const [name, position, length] of [["PixelsPerUnitX", 0, 4], ["PixelsPerUnitY", 4, 4], ["PixelUnits", 8, 1]] as const) {
        const value = String(length === 4 ? physical.getUint32(position) : data[position]);
        const instance = instances.get(name) ?? 0;
        instances.set(name, instance + 1);
        tags.push(Object.freeze({ name, rawName: name, chunkType: type, index: chunks.length,
          group: "PNG-pHYs", instance, id: position, offset: offset + 8 + position, value,
          ...(length === 1 ? { printValue: data[8] === 0 ? "Unknown" : data[8] === 1 ? "meters" : "Unknown (" + value + ")" } : {}),
          raw: data.slice(position, position + length) }));
      }
    }
    if (type === "sRGB" && !stripMetadata) {
      if (size !== 1) throw new Error("Invalid PNG sRGB length");
      // Admit the byte value, rendering label and owned tag before allocation.
      resources.admit("decoded", 48);
      resources.admit("retained", 512);
      resources.admit("work", 64);
      const value = String(data[0]);
      const printValue = ["Perceptual", "Relative Colorimetric", "Saturation", "Absolute Colorimetric"][data[0]!]
        ?? "Unknown (" + value + ")";
      const instance = instances.get("SRGBRendering") ?? 0;
      instances.set("SRGBRendering", instance + 1);
      tags.push(Object.freeze({ name: "SRGBRendering", rawName: "sRGB", chunkType: type, index: chunks.length,
        group: "PNG", instance, offset: offset + 8, value, printValue, raw: new Uint8Array(data) }));
    }
    if (type === "eXIf") inspectExif(data, resources, add, offset + 8);
    if (type === "iCCP") {
      const separator = data.indexOf(0);
      if (separator < 1 || separator > 79 || data[separator + 1] !== 0) throw new Error("Invalid PNG iCCP header");
      add("ProfileName", new TextDecoder().decode(data.subarray(0, separator)), "PNG");
      const profile = inflateMetadata(data.subarray(separator + 2), resources);
      add("ICC_Profile", `(Binary data ${profile.length} bytes, use -b option to extract)`, "ICC_Profile", offset + 8 + separator + 2, { raw: profile, binary: true });
      inspectIcc(profile, resources, (name, value, printValue) => add(name, value, "ICC_Profile", offset + 8, printValue === undefined ? undefined : { printValue }));
    }
    if (type === "tEXt" || type === "zTXt" || type === "iTXt") {
      const separator = data.indexOf(0);
      if (separator < 1 || separator > 79) throw new Error("Invalid PNG text keyword");
      resources.admit("decoded", data.length * 2);
      resources.admit("work", data.length * 8);
      const keyword = Array.from(data.subarray(0, separator), byte => String.fromCharCode(byte)).join("");
      start = separator + 1;
      let compressed = type === "zTXt";
      let language = "";
      if (type === "zTXt") {
        if (data[start++] !== 0) throw new Error("Invalid PNG zTXt compression method");
      }
      if (type === "iTXt") {
        if (start + 2 > data.length) throw new Error("PNG truncated iTXt header");
        if (data[start]! > 1) throw new Error("Invalid PNG iTXt compression flag");
        compressed = data[start] === 1;
        if (data[start + 1] !== 0) throw new Error("Invalid PNG iTXt compression method");
        const languageEnd = data.indexOf(0, start + 2);
        const translatedEnd = languageEnd < 0 ? -1 : data.indexOf(0, languageEnd + 1);
        if (translatedEnd < 0) throw new Error("PNG truncated iTXt language fields");
        language = new TextDecoder().decode(data.subarray(start + 2, languageEnd));
        start = translatedEnd + 1;
      }
      raw = compressed ? inflateMetadata(data.subarray(start), resources) : data.subarray(start);
      resources.admit("decoded", raw.length * 2);
      resources.admit("work", raw.length * 8);
      // Includes transient per-byte strings/array slots in the Latin-1 decoder,
      // owned raw bytes and interpreted UTF-16 strings, in addition to the input.
      resources.admit("retained", raw.length * 41 + data.length * 2 + 128);
      value = type !== "iTXt" ? Array.from(raw, byte => String.fromCharCode(byte)).join("") : new TextDecoder("utf-8", { ignoreBOM: true }).decode(raw);
      name = exiftoolRegistry.tags.find(name => name.toLowerCase() === keyword.toLowerCase()) ?? keyword;
      if (language) name += "-" + language;
      rawName = keyword;
      if (keyword === "XML:com.adobe.xmp") {
        for (const xmp of inspectXmp([value], resources)) {
          const instance = instances.get(xmp.name) ?? 0;
          instances.set(xmp.name, instance + 1);
          tags.push(Object.freeze({ ...xmp, chunkType: type, index: chunks.length, instance, offset: offset + 8 + start }));
        }
        rawName = undefined;
      }
    }
    if (type === "sBIT" && !stripMetadata) {
      // At most four characters per unsigned byte, including its separator.
      // Admit the strings, temporary array and owned raw bytes before allocation.
      resources.admit("decoded", size * 8);
      resources.admit("retained", size * 48 + 256);
      resources.admit("work", size * 8);
      rawName = "sBIT"; name = "SignificantBits"; raw = data;
      value = Array.from(data, byte => String(byte)).join(" ");
    }
    if (type === "oFFs") {
      if (size !== 9) throw new Error("Invalid PNG oFFs length");
      // Two uint32 values and their unit label take at most 32 characters.
      resources.admit("decoded", 64);
      resources.admit("retained", 512);
      resources.admit("work", 64);
      rawName = "oFFs"; name = "ImageOffset"; raw = data;
      // PNG.pm uses ValueConv, so numeric output retains the unit label.
      value = view.getUint32(offset + 8) + ", " + view.getUint32(offset + 12)
        + (data[8] ? " (microns)" : " (pixels)");
    }
    if (type === "bKGD" && !stripMetadata) {
      const colorType = bytes[25];
      if (size !== (colorType === 3 ? 1 : colorType === 0 || colorType === 4 ? 2 : 6)) throw new Error("Invalid PNG bKGD length");
      // At most three uint16 samples: 17 characters plus owned bytes and tag.
      resources.admit("decoded", 34);
      resources.admit("retained", 512);
      resources.admit("work", 64);
      rawName = "bKGD"; name = "BackgroundColor"; raw = data;
      if (size === 1) value = String(data[0]);
      else {
        const samples: number[] = [];
        for (let position = 0; position < size; position += 2) samples.push(view.getUint16(offset + 8 + position));
        value = samples.join(" ");
      }
    }
    if (type === "gAMA" && !stripMetadata) {
      if (size !== 4) throw new Error("Invalid PNG gAMA length");
      // The uint32 reciprocal has at most 11 characters, including rounding.
      resources.admit("decoded", 22);
      resources.admit("retained", 256);
      resources.admit("work", 64);
      rawName = "gAMA"; name = "Gamma"; raw = data;
      const stored = view.getUint32(offset + 8);
      // ExifTool PNG.pm reports decoding gamma, retaining raw bytes for zero.
      value = stored ? String(Math.floor(1e9 / stored + 0.5) / 1e4) : String.fromCharCode(...data);
    }
    if (type === "tIME") {
      if (size !== 7) throw new Error("Invalid PNG tIME length");
      resources.admit("decoded", 50);
      resources.admit("retained", 256);
      resources.admit("work", 128);
      rawName = "tIME"; name = "ModifyDate"; raw = data;
      const fields = [(data[0]! << 8) | data[1]!, ...data.subarray(2)];
      const parts = fields.map((field, index) => String(field).padStart(index === 0 ? 4 : 2, "0"));
      value = parts.slice(0, 3).join(":") + " " + parts.slice(3).join(":");
    }
    if (rawName !== undefined && raw !== undefined) {
      const instance = instances.get(name) ?? 0;
      instances.set(name, instance + 1);
      tag = Object.freeze({ name, rawName, chunkType: type, index: chunks.length, value, raw: new Uint8Array(raw), instance, offset: offset + 8 + start, group: "PNG" });
      tags.push(tag);
    }
    chunks.push({ type, bytes: bytes.subarray(offset, end), ...(tag ? { tag } : {}) });
    if (type === "IEND") { if (size) throw new Error("Invalid PNG IEND"); ended = true; }
    offset = end;
  }
  if (!ended) throw new Error("PNG truncated: missing IEND");
  return { chunks, tags };
}

export function inspectPng(input: Uint8Array, options: EngineOptions | Resources, composite = true, fast = false): { readonly tags: readonly MetadataTag[] } {
  const resources = options instanceof Resources ? options : new Resources(options);
  // Command acquisition already admits input into shared resources.
  if (!(options instanceof Resources)) resources.admit("input", input.length);
  return Object.freeze({ tags: Object.freeze(parse(input, resources, false, composite, fast).tags) });
}

/** Selected scalar writes only. Unknown metadata and every other chunk stay exact. */
export function editPng(input: Uint8Array, assignments: readonly TagAssignment[], options: EngineOptions | Resources, onNonNumericShift?: (name: string) => void, zip = false): Uint8Array {
  const resources = options instanceof Resources ? options : new Resources(options);
  // Command acquisition already admits input into shared resources.
  if (!(options instanceof Resources)) resources.admit("input", input.length);
  const all = assignments.length === 1 && assignments[0]!.name.toLowerCase() === "all" && assignments[0]!.operation === "set" && assignments[0]!.value === "";
  const { chunks, tags } = parse(input, resources, all);
  resources.admit("retained", assignments.length * 128);
  resources.admit("work", assignments.length * (chunks.length + 1));
  if (all && chunks.some(chunk => !renderingChunks.includes(chunk.type) && !metadataChunks.includes(chunk.type))) throw new Error("PNG all deletion with unqualified chunks is not yet supported");
  const operations = new Map<string, TagAssignment[]>();
  for (const assignment of assignments) {
    resources.admit("decoded", (assignment.name.length + assignment.value.length) * 2);
    resources.admit("work", assignment.name.length * 5 + assignment.value.length * 3);
    resources.admit("work", (chunks.length + assignments.length) * (assignment.value.length + assignment.name.length + 1));
    resources.admit("retained", assignment.name.length * 10 + assignment.value.length * 6);
    if (all) continue;
    const name = exiftoolRegistry.tags.find(name => name.toLowerCase() === assignment.name.toLowerCase());
    if (!name || !exiftoolRegistry.writeChunks[name]) throw new Error("Tag write not yet supported: " + assignment.name);
    if (name !== "ModifyDate" && assignment.operation === "add") {
      const group = exiftoolRegistry.scalarShiftErrorGroups[name];
      if (group && !isNumericShift(assignment.value)) throw new Error("Shift value for " + group + ":" + name + " is not a number");
    }
    if (assignment.operation !== "set" && assignment.operation !== "remove" && assignment.operation !== "add") throw new Error("Invalid tag operation");
    const prior = assignment.operation === "set" ? [] : operations.get(name) ?? [];
    prior.push(assignment); operations.set(name, prior);
  }
  const replacements = new Map<string, string | Uint8Array>();
  const removed = new Set<Chunk>();
  const edits = new Map<Chunk, string | undefined>();
  for (const [name, ops] of operations) {
    if (name === "Orientation") {
      const existing = chunks.filter(chunk => chunk.type === "eXIf");
      if (existing.length > 1) throw new Error("Multiple EXIF directories not yet supported for writes");
      const before = tags.find(tag => tag.chunkType === "eXIf" && tag.group === "IFD0" && tag.name === name)?.value;
      let value = before;
      for (const op of ops) value = editScalar(value, { ...op, name });
      if (value === before) continue;
      const data = rewriteExif(existing[0]?.bytes.subarray(8, -4)
        ?? new Uint8Array([73,73,42,0,8,0,0,0,0,0,0,0,0,0]),
      new Map([[0x0112, { value: value ?? "" }]]), resources, false);
      resources.admit("retained", data.length + 12);
      resources.admit("work", data.length);
      replacements.set(name, pngChunk("eXIf", data, resources.limits.maxOutputBytes, resources.checkBudget));
      for (const chunk of existing) removed.add(chunk);
      continue;
    }
    const existing = chunks.filter(chunk => chunk.tag?.name === name && exiftoolRegistry.writeChunks[name]?.includes(chunk.type));
    resources.admit("retained", (existing.length + 1) * 16);
    let skipped = false;
    const nonNumeric = () => { skipped = true; };
    for (const chunk of existing.length ? existing : [undefined]) {
      let value = chunk?.tag?.value;
      for (const op of ops) value = editScalar(value, { ...op, name }, nonNumeric);
      if (!ops.some(op => op.operation === "set") && value === chunk?.tag?.value) continue;
      // Replace or delete each existing occurrence at its original position.
      if (chunk) edits.set(chunk, value);
      else if (value !== undefined) replacements.set(name, value);
    }
    if (skipped) onNonNumericShift?.(name);
  }

  const output: Uint8Array[] = [signature];
  let outputSize = 8;
  resources.admit("output", 8);
  const append = (bytes: Uint8Array): void => { resources.admit("output", bytes.length); outputSize += bytes.length; output.push(bytes); };
  const appendTag = (name: string, value: string | Uint8Array): void => {
    if (typeof value !== "string") { append(value); return; }
    if (name === "ModifyDate") {
      const data = encodePngTime(value, resources);
      resources.admit("work", 128);
      resources.admit("retained", 19);
      resources.admit("output", 19);
      outputSize += 19;
      output.push(pngChunk("tIME", data, 19, resources.checkBudget));
      return;
    }
    // Default native UTF-8 policy uses iTXt for every non-ASCII value,
    // including characters that could also be represented in Latin-1.
    resources.admit("work", value.length * 2);
    let valueBytes = 0;
    let international = false;
    for (let index = 0; index < value.length; index++) {
      if (index % 4096 === 0) resources.checkBudget?.();
      const code = value.charCodeAt(index);
      international ||= code > 127;
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(++index);
        if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error("Unpaired surrogate in PNG text write");
        valueBytes += 4;
      } else {
        if (code >= 0xdc00 && code <= 0xdfff) throw new Error("Unpaired surrogate in PNG text write");
        valueBytes += code < 128 ? 1 : code < 2048 ? 2 : 3;
      }
    }
    const prefix = name + (international ? (zip ? "\0\x01\0\0\0" : "\0\0\0\0\0") : (zip ? "\0\0" : "\0"));
    let compressed: Uint8Array | undefined;
    if (zip) {
      // Level 6 searches at most 128 candidates of up to 258 bytes per input
      // position. Admit that work and the bounded encoder state before encoding.
      resources.admit("work", valueBytes * 128 * 258);
      resources.admit("retained", 1024 * 1024 + valueBytes);
      compressed = transformBytes(new TextEncoder().encode(value), {
        direction: "encode", format: "zlib", chunkSize: 4096,
        memoryBudget: { reserve(bytes) {
          // Compression scratch and owned intermediate slabs are retained
          // storage; the final PNG chunk is output-admitted below.
          resources.admit("retained", bytes);
          resources.admit("work", bytes + 65536);
          return () => {};
        } },
      });
    }
    const dataSize = prefix.length + (compressed?.length ?? valueBytes);
    const size = dataSize + 12;
    resources.admit("work", dataSize * 12);
    resources.admit("retained", prefix.length * 2 + valueBytes + dataSize + size);
    resources.admit("output", size);
    const data = new Uint8Array(dataSize);
    for (let index = 0; index < prefix.length; index++) data[index] = prefix.charCodeAt(index);
    data.set(compressed ?? new TextEncoder().encode(value), prefix.length);
    outputSize += size;
    output.push(pngChunk(international ? "iTXt" : zip ? "zTXt" : "tEXt", data, size, resources.checkBudget));
  };
  let inserted = false;
  for (const chunk of chunks) {
    resources.checkBudget?.();
    if (all && metadataChunks.includes(chunk.type)) continue;
    if (removed.has(chunk)) continue;
    if (edits.has(chunk)) {
      const value = edits.get(chunk);
      if (value !== undefined) appendTag(chunk.tag!.name, value);
      continue;
    }
    if (chunk.type === "IDAT" && !inserted) {
      inserted = true;
      for (const [name, value] of replacements) appendTag(name, value);
    }
    append(chunk.bytes);
  }
  resources.admit("retained", outputSize);
  resources.admit("work", outputSize);
  const result = new Uint8Array(outputSize);
  let position = 0;
  for (const bytes of output) { result.set(bytes, position); position += bytes.length; }
  resources.signal.throwIfAborted();
  return result;
}
