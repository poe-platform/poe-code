import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

/** SIZ immediately follows SOC; compressed tile data is never inspected. */
export function inspectJpeg2000Codestream(bytes: Uint8Array, resources: Resources, composite: boolean): readonly MetadataTag[] {
  resources.admit("work", 42);
  resources.admit("retained", 128);
  if (bytes.length < 42 || bytes[0] !== 0xff || bytes[1] !== 0x4f || bytes[2] !== 0xff || bytes[3] !== 0x51) {
    throw new Error("Invalid or truncated JPEG 2000 codestream header");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = view.getUint16(4), components = view.getUint16(40);
  if (!components || size !== 38 + components * 3 || size > bytes.length - 4) {
    throw new Error("Invalid or truncated JPEG 2000 SIZ length");
  }
  const width = view.getUint32(8) - view.getUint32(16);
  const height = view.getUint32(12) - view.getUint32(20);
  if (width <= 0 || height <= 0) throw new Error("Invalid JPEG 2000 dimensions");
  const tags: MetadataTag[] = [];
  const add = (name: string, value: string, group: string, offset: number): void => {
    resources.admit("work", name.length + value.length);
    resources.admit("decoded", value.length * 2);
    resources.admit("retained", value.length * 8 + 256);
    tags.push({ name, rawName: name, value, group, chunkType: "SIZ", index: tags.length,
      instance: 0, offset, raw: new TextEncoder().encode(value) });
  };
  add("ImageWidth", String(width), "JPEG2000", 8);
  add("ImageHeight", String(height), "JPEG2000", 12);
  add("FileType", "J2C", "File", 0);
  add("MIMEType", "image/x-j2c", "File", 0);
  if (composite) add("ImageSize", `${width}x${height}`, "Composite", 8);
  return tags;
}

/** Read the boxed JP2 image header without inspecting the codestream. */
export function inspectJpeg2000(bytes: Uint8Array, resources: Resources, composite: boolean): readonly MetadataTag[] {
  resources.admit("work", 12);
  resources.admit("retained", 128);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12 || view.getUint32(0) !== 12 || view.getUint32(4) !== 0x6a502020 || view.getUint32(8) !== 0x0d0a870a) {
    throw new Error("Invalid or truncated JPEG 2000 signature");
  }
  let end = bytes.length, inHeader = false;
  for (let offset = 12; offset < end;) {
    resources.admit("work", 8);
    if (end - offset < 8) throw new Error("Truncated JPEG 2000 box");
    let size = view.getUint32(offset), headerSize = 8;
    const type = view.getUint32(offset + 4);
    if (size === 1) {
      resources.admit("work", 8);
      if (end - offset < 16) throw new Error("Truncated JPEG 2000 extended box");
      size = view.getUint32(offset + 8) * 0x100000000 + view.getUint32(offset + 12);
      headerSize = 16;
    } else if (size === 0) size = bytes.length - offset;
    if (!Number.isSafeInteger(size) || size < headerSize || size > end - offset) throw new Error("Invalid JPEG 2000 box length");
    const payload = offset + headerSize;
    if (!inHeader && type === 0x6a703268) { // jp2h
      end = offset + size;
      offset = payload;
      inHeader = true;
      continue;
    }
    if (inHeader && type === 0x69686472) { // ihdr
      resources.admit("work", 14);
      if (size - headerSize < 14) throw new Error("Truncated JPEG 2000 image header");
      const height = view.getUint32(payload), width = view.getUint32(payload + 4);
      if (!width || !height) throw new Error("Invalid JPEG 2000 dimensions");
      const tags: MetadataTag[] = [];
      const add = (name: string, value: string, group: string, tagOffset: number): void => {
        resources.admit("work", name.length + value.length);
        resources.admit("decoded", value.length * 2);
        resources.admit("retained", value.length * 8 + 256);
        tags.push({ name, rawName: name, value, group, chunkType: "ihdr", index: tags.length,
          instance: 0, offset: tagOffset, raw: new TextEncoder().encode(value) });
      };
      add("ImageHeight", String(height), "JPEG2000", payload);
      add("ImageWidth", String(width), "JPEG2000", payload + 4);
      add("FileType", "JP2", "File", 0);
      add("MIMEType", "image/jp2", "File", 0);
      if (composite) add("ImageSize", `${width}x${height}`, "Composite", payload);
      return tags;
    }
    offset += size;
  }
  throw new Error("Missing JPEG 2000 image header");
}
