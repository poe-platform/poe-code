import type { Resources } from "./resources.js";

/** Read the text tags shared by ICC v2 and v4 profiles. Other tags stay opaque. */
export function inspectIcc(bytes: Uint8Array, resources: Resources, add: (name: string, value: string) => void): void {
  if (bytes.length < 132 || new TextDecoder().decode(bytes.subarray(36, 40)) !== "acsp") throw new Error("Invalid ICC profile header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const size = view.getUint32(0), count = view.getUint32(128);
  if (size < 132 || size > bytes.length || count > (size - 132) / 12) throw new Error("Truncated ICC profile");
  const names: Readonly<Record<string, string>> = { desc: "ProfileDescription", cprt: "ProfileCopyright", dmnd: "DeviceMfgDesc", dmdd: "DeviceModelDesc" };
  for (let index = 0; index < count; index++) {
    resources.admit("work", 12);
    const entry = 132 + index * 12;
    const name = names[new TextDecoder().decode(bytes.subarray(entry, entry + 4))];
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
    let encoding = "utf-8";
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
      if (!count) continue;
      let record = 16;
      for (let i = 0; i < count; i++) {
        resources.admit("work", 1);
        const start = 16 + i * width;
        if (tag.getUint32(start) === 0x656e5553) { record = start; break; }
      }
      const size = tag.getUint32(record + 4), start = tag.getUint32(record + 8);
      if (size % 2 || start > length || size > length - start) throw new Error("Truncated ICC localized text");
      raw = data.subarray(start, start + size);
      encoding = "utf-16be";
    } else continue;
    const value = new TextDecoder(encoding).decode(raw);
    add(name, value.endsWith("\0") ? value.slice(0, -1) : value);
  }
}
