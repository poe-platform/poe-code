import { inspectExif, type AddJpegTag } from "./jpeg-exif.js";
import { inspectIcc } from "./icc.js";
import { inspectXmp } from "./xmp.js";
import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

export function inspectWebp(bytes: Uint8Array, resources: Resources, composite: boolean): { tags: MetadataTag[] } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = 8 + view.getUint32(4, true);
  if (end < 12 || end > bytes.length) throw new Error("Invalid or truncated WebP RIFF extent");
  const tags: MetadataTag[] = [];
  const instances = new Map<string, number>();
  const add: AddJpegTag = (name, value, group, offset, details) => {
    resources.admit("work", value.length + name.length);
    resources.admit("decoded", value.length * 2);
    resources.admit("retained", value.length * 8 + 256);
    const instance = instances.get(name) ?? 0;
    instances.set(name, instance + 1);
    tags.push({ name, rawName: name, value, group, chunkType: "RIFF", index: tags.length,
      instance, offset, raw: details?.raw ?? new TextEncoder().encode(value), ...details });
  };
  add("FileType", "WEBP", "File", 0);
  add("MIMEType", "image/webp", "File", 0);
  let width = 0, height = 0, extended = false;
  for (let offset = 12; offset < end;) {
    resources.admit("work", 8);
    if (offset + 8 > end) throw new Error("Invalid or truncated WebP chunk header");
    const type = view.getUint32(offset);
    const length = view.getUint32(offset + 4, true);
    const start = offset + 8, next = start + length + (length & 1);
    if (next > end) throw new Error("Invalid or truncated WebP chunk");
    const data = bytes.subarray(start, start + length);
    if (type === 0x56503858) { // VP8X canvas takes precedence over the encoded frame.
      if (length < 10) throw new Error("Invalid or truncated WebP VP8X header");
      resources.admit("work", 32);
      resources.admit("decoded", 512);
      resources.admit("retained", 4096);
      const flags = view.getUint32(start, true);
      const names = ["[0]", "Animation", "XMP", "EXIF", "Alpha", "ICC Profile"];
      const values: string[] = [];
      for (let bit = 0; bit < 32; bit++) if (flags & (1 << bit)) values.push(names[bit] ?? `[${bit}]`);
      add("WebP_Flags", String(flags), "RIFF", start, { printValue: values.join(", ") || "(none)" });
      width = 1 + (data[4]! | (data[5]! << 8) | (data[6]! << 16));
      height = 1 + (data[7]! | (data[8]! << 8) | (data[9]! << 16));
      extended = true;
    } else if (type === 0x56503820 && !extended) { // VP8
      if (length < 10) throw new Error("Invalid or truncated WebP VP8 header");
      width = view.getUint16(start + 6, true) & 0x3fff;
      height = view.getUint16(start + 8, true) & 0x3fff;
    } else if (type === 0x5650384c && !extended) { // VP8L
      if (length < 5) throw new Error("Invalid or truncated WebP VP8L header");
      width = 1 + (((data[2]! & 0x3f) << 8) | data[1]!);
      height = 1 + (((data[4]! & 0x0f) << 10) | (data[3]! << 2) | ((data[2]! & 0xc0) >> 6));
    } else if (type === 0x45584946) { // EXIF, with or without the legacy Exif signature.
      const prefix = length >= 6 && view.getUint32(start) === 0x45786966 && view.getUint16(start + 4) === 0 ? 6 : 0;
      inspectExif(data.subarray(prefix), resources, add, start + prefix);
    } else if (type === 0x49434350) { // ICCP
      add("ICC_Profile", `(Binary data ${length} bytes, use -b option to extract)`, "ICC_Profile", start, { raw: data, binary: true });
      inspectIcc(data, resources, (name, value, printValue) => add(name, value, "ICC_Profile", start, printValue === undefined ? undefined : { printValue }));
    } else if (type === 0x584d5020) { // XMP
      resources.admit("work", length);
      resources.admit("decoded", length * 2);
      resources.admit("retained", length * 4);
      add("XMP", `(Binary data ${length} bytes, use -b option to extract)`, "XMP", start, { raw: data, binary: true });
      const encoding = data[0] === 0xfe && data[1] === 0xff || data[0] === 0 && data[1] === 60 ? "utf-16be"
        : data[0] === 0xff && data[1] === 0xfe || data[0] === 60 && data[1] === 0 ? "utf-16le" : "utf-8";
      for (const tag of inspectXmp([new TextDecoder(encoding).decode(data)], resources)) add(tag.name, tag.value, tag.group, start, { raw: tag.raw, ...(tag.listValues ? { listValues: tag.listValues } : {}) });
    }
    offset = next;
  }
  if (width > 0 && height > 0) {
    add("ImageWidth", String(width), "RIFF", 12);
    add("ImageHeight", String(height), "RIFF", 12);
    if (composite) add("ImageSize", `${width}x${height}`, "Composite", 12);
  }
  return { tags };
}
