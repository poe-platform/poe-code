import { iccManufacturers, iccPlatforms, iccProfileClasses } from "./icc-signatures.js";
import { iccTags } from "./jpeg-tags.js";
import type { Resources } from "./resources.js";

/** Read the text tags shared by ICC v2 and v4 profiles. Other tags stay opaque. */
export function inspectIcc(bytes: Uint8Array, resources: Resources, add: (name: string, value: string, printValue?: string) => void): void {
  if (bytes.length < 132 || new TextDecoder().decode(bytes.subarray(36, 40)) !== "acsp") throw new Error("Invalid ICC profile header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const size = view.getUint32(0), count = view.getUint32(128);
  if (size < 132 || size > bytes.length || count > (size - 132) / 12) throw new Error("Truncated ICC profile");
  resources.admit("work", 128);
  const text = (offset: number): string => new TextDecoder().decode(bytes.subarray(offset, offset + 4));
  for (const [name, offset, labels] of [["ProfileCMMType", 4, iccManufacturers], ["ProfileClass", 12, iccProfileClasses],
    ["ColorSpaceData", 16], ["ProfileConnectionSpace", 20], ["ProfileFileSignature", 36], ["PrimaryPlatform", 40, iccPlatforms],
    ["DeviceManufacturer", 48, iccManufacturers], ["DeviceModel", 52], ["ProfileCreator", 80, iccManufacturers]] as const) {
    const signature = text(offset);
    add(name, signature, labels?.[signature]);
  }
  add("ProfileVersion", String(view.getUint16(8)), `${bytes[8]}.${bytes[9]! >>> 4}.${bytes[9]! & 15}`);
  add("ProfileDateTime", [24, 26, 28].map(offset => String(view.getUint16(offset)).padStart(2, "0")).join(":") + " " + [30, 32, 34].map(offset => String(view.getUint16(offset)).padStart(2, "0")).join(":"));
  const intent = view.getUint32(64);
  add("RenderingIntent", String(intent), ["Perceptual", "Media-Relative Colorimetric", "Saturation", "ICC-Absolute Colorimetric"][intent]);
  add("ConnectionSpaceIlluminant", [68, 72, 76].map(offset => String(view.getInt32(offset) / 65536)).join(" "));

  for (let index = 0; index < count; index++) {
    resources.admit("work", 12);
    const entry = 132 + index * 12;
    const name = iccTags[new TextDecoder().decode(bytes.subarray(entry, entry + 4))];
    if (!name) continue;
    const offset = view.getUint32(entry + 4), length = view.getUint32(entry + 8);
    if (offset > size || length > size - offset || length < 8) throw new Error("Truncated ICC text tag");
    resources.admit("decoded", length * 2);
    resources.admit("retained", length * 8 + 256);
    resources.admit("work", length * 4);
    const data = bytes.subarray(offset, offset + length);
    const tag = new DataView(data.buffer, data.byteOffset, data.length);
    const type = new TextDecoder().decode(data.subarray(0, 4));
    let raw: Uint8Array;
    if (type === "desc") {
      if (length < 12) throw new Error("Truncated ICC description");
      const count = tag.getUint32(8);
      if (count > length - 12) throw new Error("Truncated ICC description");
      raw = data.subarray(12, 12 + count);
    } else if (type === "text") raw = data.subarray(8);
    else if (type === "mluc") {
      if (length < 16) throw new Error("Truncated ICC localized text");
      const count = tag.getUint32(8), width = tag.getUint32(12);
      if (width < 12 || count > (length - 16) / width) throw new Error("Invalid ICC localized text table");
      for (let i = 0; i < count; i++) {
        const record = 16 + i * width;
        const size = tag.getUint32(record + 4), start = tag.getUint32(record + 8);
        if (size % 2 || start > length || size > length - start) throw new Error("Truncated ICC localized text");
        // Records may share string ranges, so charge each decode independently.
        resources.admit("work", size * 4 + 1);
        resources.admit("decoded", size * 2);
        resources.admit("retained", size * 8 + 256);
        const code = new TextDecoder().decode(data.subarray(record, record + 4)).toLowerCase();
        const valid = code.length === 4 && [...code].every(char => char >= "a" && char <= "z");
        const localizedName = valid && code !== "enus" ? name + "-" + code.slice(0, 2) + "-" + code.slice(2).toUpperCase() : name;
        const value = new TextDecoder("utf-16be").decode(data.subarray(start, start + size));
        add(localizedName, value.endsWith("\0") ? value.slice(0, -1) : value);
      }
      continue;
    } else continue;
    const value = new TextDecoder().decode(raw);
    add(name, value.endsWith("\0") ? value.slice(0, -1) : value);
  }
}
