import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

/** Inspect the first INFO header in a single-page IFF DjVu, without decoding chunk bodies. */
export function inspectDjvu(bytes: Uint8Array, resources: Resources, composite: boolean): readonly MetadataTag[] {
  resources.admit("work", 16);
  resources.admit("retained", 128);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 16 || view.getUint32(0) !== 0x41542654 || view.getUint32(4) !== 0x464f524d || view.getUint32(12) !== 0x444a5655) {
    throw new Error("Invalid or unsupported single-page DjVu header");
  }
  const end = 12 + view.getUint32(8);
  if (end < 16 || end > bytes.length) throw new Error("Invalid or truncated DjVu FORM length");
  for (let offset = 16; offset < end;) {
    resources.admit("work", 8);
    if (end - offset < 8) throw new Error("Truncated DjVu chunk header");
    const type = view.getUint32(offset), size = view.getUint32(offset + 4);
    const payload = offset + 8;
    if (size > end - payload) throw new Error("Invalid DjVu chunk length");
    if (type === 0x494e464f) { // INFO
      resources.admit("work", 10);
      if (size < 10) throw new Error("Truncated DjVu INFO header");
      const width = view.getUint16(payload), height = view.getUint16(payload + 2);
      if (!width || !height) throw new Error("Invalid DjVu dimensions");
      const tags: MetadataTag[] = [];
      const add = (name: string, value: string, group: string, tagOffset: number, printValue?: string): void => {
        resources.admit("work", name.length + value.length);
        resources.admit("decoded", value.length * 2);
        resources.admit("retained", value.length * 8 + 256);
        tags.push({ name, rawName: name, value, group, chunkType: "INFO", index: tags.length,
          instance: 0, offset: tagOffset, raw: new TextEncoder().encode(value), ...(printValue === undefined ? {} : { printValue }) });
      };
      add("ImageWidth", String(width), "DjVu", payload);
      add("ImageHeight", String(height), "DjVu", payload + 2);
      add("DjVuVersion", `${bytes[payload + 5]}.${bytes[payload + 4]}`, "DjVu", payload + 4);
      add("SpatialResolution", String(view.getUint16(payload + 6, true)), "DjVu", payload + 6);
      add("Gamma", String(bytes[payload + 8]! / 10), "DjVu", payload + 8);
      const orientation = bytes[payload + 9]! & 7;
      const orientations: Readonly<Record<number, string>> = { 1: "Horizontal (normal)", 2: "Rotate 180", 5: "Rotate 90 CW", 6: "Rotate 270 CW" };
      add("Orientation", String(orientation), "DjVu", payload + 9, orientations[orientation] ?? `Unknown (${orientation})`);
      add("FileType", "DJVU", "File", 0);
      add("MIMEType", "image/vnd.djvu", "File", 0);
      if (composite) add("ImageSize", `${width}x${height}`, "Composite", payload);
      return tags;
    }
    offset = payload + size + (size % 2);
    if (offset > end) throw new Error("Truncated DjVu chunk padding");
  }
  throw new Error("Missing DjVu INFO header");
}
