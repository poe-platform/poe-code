import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

export function inspectPcx(bytes: Uint8Array, resources: Resources, composite: boolean): readonly MetadataTag[] {
  resources.admit("work", 128);
  if (bytes.length < 128 || bytes[0] !== 10 || ![0, 2, 3, 4, 5].includes(bytes[1]!) ||
    bytes[2]! > 1 || ![1, 2, 4, 8].includes(bytes[3]!)) {
    throw new Error("Invalid or truncated PCX header");
  }
  resources.admit("retained", 128);
  const view = new DataView(bytes.buffer, bytes.byteOffset, 128);
  const width = view.getUint16(8, true) - view.getUint16(4, true) + 1;
  const height = view.getUint16(10, true) - view.getUint16(6, true) + 1;
  if (width <= 0 || height <= 0) throw new Error("Invalid PCX dimensions");
  const tags: MetadataTag[] = [];
  const add = (name: string, value: string, group: string, offset: number): void => {
    resources.admit("work", name.length + value.length);
    resources.admit("decoded", value.length * 2);
    resources.admit("retained", value.length * 8 + 256);
    tags.push({ name, rawName: name, value, group, chunkType: "PCX", index: tags.length,
      instance: 0, offset, raw: new TextEncoder().encode(value) });
  };
  add("ImageWidth", String(width), "PCX", 8);
  add("ImageHeight", String(height), "PCX", 10);
  add("FileType", "PCX", "File", 0);
  add("MIMEType", "image/x-pcx", "File", 0);
  if (composite) add("ImageSize", `${width}x${height}`, "Composite", 8);
  return tags;
}
