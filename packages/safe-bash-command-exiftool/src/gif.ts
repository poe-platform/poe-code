import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

/** GIF dimensions belong to the logical screen, independent of frame payloads. */
export function inspectGif(bytes: Uint8Array, resources: Resources, composite: boolean): readonly MetadataTag[] {
  resources.admit("work", 13);
  if (bytes.length < 13 || bytes[0] !== 71 || bytes[1] !== 73 || bytes[2] !== 70 ||
    bytes[3] !== 56 || (bytes[4] !== 55 && bytes[4] !== 57) || bytes[5] !== 97) {
    throw new Error("Invalid or truncated GIF header");
  }
  resources.admit("retained", 128);
  const view = new DataView(bytes.buffer, bytes.byteOffset, 13);
  const width = view.getUint16(6, true), height = view.getUint16(8, true);
  const tags: MetadataTag[] = [];
  const add = (name: string, value: string, group: string, offset: number): void => {
    resources.admit("work", name.length + value.length);
    resources.admit("decoded", value.length * 2);
    resources.admit("retained", value.length * 8 + 256);
    tags.push({ name, rawName: name, value, group, chunkType: "GIF", index: tags.length,
      instance: 0, offset, raw: new TextEncoder().encode(value) });
  };
  add("ImageWidth", String(width), "GIF", 6);
  add("ImageHeight", String(height), "GIF", 8);
  add("FileType", "GIF", "File", 0);
  add("MIMEType", "image/gif", "File", 0);
  if (composite) add("ImageSize", `${width}x${height}`, "Composite", 6);
  return tags;
}
