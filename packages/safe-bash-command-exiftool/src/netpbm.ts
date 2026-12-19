import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

const maxHeaderBytes = 64 * 1024;

/** Read binary Netpbm header tokens without decoding or scanning raster bytes. */
export function inspectNetpbm(bytes: Uint8Array, resources: Resources, composite: boolean): readonly MetadataTag[] {
  resources.admit("work", 2);
  if (bytes[0] !== 80 || (bytes[1] !== 52 && bytes[1] !== 53 && bytes[1] !== 54)) throw new Error("Unsupported Netpbm magic");
  let offset = 2;
  const read = (): number => {
    if (offset >= maxHeaderBytes) throw new Error("Netpbm header exceeds 64 KiB");
    if (offset >= bytes.length) throw new Error("Truncated Netpbm header");
    resources.admit("work", 1);
    return bytes[offset++]!;
  };
  const whitespace = (byte: number): boolean => byte === 32 || (byte >= 9 && byte <= 13);
  let byte = read();
  if (!whitespace(byte)) throw new Error("Invalid Netpbm header separator");
  const integer = (): number => {
    while (whitespace(byte) || byte === 35) {
      if (byte === 35) {
        do { byte = read(); } while (byte !== 10 && byte !== 13);
      }
      byte = read();
    }
    let value = 0;
    if (byte < 48 || byte > 57) throw new Error("Invalid Netpbm header number");
    do {
      value = value * 10 + byte - 48;
      if (!Number.isSafeInteger(value)) throw new Error("Invalid Netpbm header number");
      byte = read();
    } while (byte >= 48 && byte <= 57);
    if ((!whitespace(byte) && byte !== 35) || value === 0) throw new Error("Invalid Netpbm header number");
    return value;
  };
  const width = integer(), height = integer();
  if (bytes[1] !== 52 && integer() > 65535) throw new Error("Invalid Netpbm maximum sample value");
  // The final token's delimiter is the last byte inspected. Pixel bytes may
  // themselves be whitespace, '#', or digits and must never become tokens.
  const fileType = bytes[1] === 52 ? "PBM" : bytes[1] === 53 ? "PGM" : "PPM";
  const mime = bytes[1] === 52 ? "bitmap" : bytes[1] === 53 ? "graymap" : "pixmap";
  resources.admit("retained", 128);
  const tags: MetadataTag[] = [];
  const add = (name: string, value: string, group: string): void => {
    resources.admit("work", name.length + value.length);
    resources.admit("decoded", value.length * 2);
    resources.admit("retained", value.length * 8 + 256);
    tags.push({ name, rawName: name, value, group, chunkType: "PPM", index: tags.length,
      instance: 0, offset: 0, raw: new TextEncoder().encode(value) });
  };
  add("ImageWidth", String(width), "PPM");
  add("ImageHeight", String(height), "PPM");
  add("FileType", fileType, "File");
  add("MIMEType", "image/x-portable-" + mime, "File");
  if (composite) add("ImageSize", `${width}x${height}`, "Composite");
  return tags;
}
