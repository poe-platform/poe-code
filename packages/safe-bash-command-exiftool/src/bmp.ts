import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

/** Windows V3 dimensions come entirely from the DIB header, not pixel rows. */
export function inspectBmp(bytes: Uint8Array, resources: Resources, composite: boolean): readonly MetadataTag[] {
  resources.admit("work", 54);
  if (bytes.length < 54 || bytes[0] !== 66 || bytes[1] !== 77) throw new Error("Invalid or truncated BMP header");
  resources.admit("retained", 128);
  const view = new DataView(bytes.buffer, bytes.byteOffset, 54);
  if (view.getUint32(14, true) !== 40) throw new Error("Unsupported BMP DIB header; expected Windows V3");
  const width = view.getInt32(18, true), height = Math.abs(view.getInt32(22, true));
  const tags: MetadataTag[] = [];
  const add = (name: string, value: string, group: string, offset: number): void => {
    resources.admit("work", name.length + value.length);
    resources.admit("decoded", value.length * 2);
    resources.admit("retained", value.length * 8 + 256);
    tags.push({ name, rawName: name, value, group, chunkType: "BMP", index: tags.length,
      instance: 0, offset, raw: new TextEncoder().encode(value) });
  };
  add("ImageWidth", String(width), "BMP", 18);
  add("ImageHeight", String(height), "BMP", 22);
  add("FileType", "BMP", "File", 0);
  add("MIMEType", "image/bmp", "File", 0);
  if (composite) add("ImageSize", `${width}x${height}`, "Composite", 18);
  return tags;
}
