import type { ImageMetadata } from "../ast.js";
import { jpegIptcPayload } from "./iptc.js";

/** Resource boundaries include the padded Pascal name and even-sized data. */
function* resources(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at < bytes.length;) {
    if (at + 12 > bytes.length || view.getUint32(at) !== 0x3842494d) throw new Error("Invalid Photoshop resource");
    const nameSize = bytes[at + 6]! + 1, sizeAt = at + 6 + nameSize + nameSize % 2;
    if (sizeAt + 4 > bytes.length) throw new Error("Truncated Photoshop resource name");
    const length = view.getUint32(sizeAt), start = sizeAt + 4, end = start + length + length % 2;
    if (end > bytes.length) throw new Error("Truncated Photoshop resource data");
    yield { id: view.getUint16(at + 4), bytes: bytes.subarray(at, end), data: bytes.subarray(start, start + length) };
    at = end;
  }
}

export function readJpegPhotoshop(payload: Uint8Array): Uint8Array | undefined {
  if (new TextDecoder().decode(payload.subarray(0, 14)) !== "Photoshop 3.0\0" || payload.length === 14) return;
  const profile = payload.subarray(14);
  try { for (const resource of resources(profile)) void resource; } catch { return; }
  return profile.slice();
}

export function readPhotoshopResolution(profile: Uint8Array): ImageMetadata["resolution"] {
  for (const resource of resources(profile)) {
    if (resource.id !== 0x03ed || resource.data.length !== 16) continue;
    const view = new DataView(resource.data.buffer, resource.data.byteOffset, 16);
    const x = view.getUint32(0) / 65536, y = view.getUint32(8) / 65536;
    if (!x || !y) continue;
    // Values are always pixels/inch; the horizontal display unit applies to both axes.
    return view.getUint16(4) === 2 ? { x: x / 2.54, y: y / 2.54, unit: "cm" } : { x, y, unit: "inch" };
  }
}

/** Reconcile editable IPTC and resolution while preserving other resource bytes. */
export function photoshopProfile(photoshop: Uint8Array | undefined, iptc: Uint8Array | undefined, metadata?: { readonly density: number; readonly resolution?: ImageMetadata["resolution"] }): Uint8Array | undefined {
  const blocks: Uint8Array[] = [];
  let written = false;
  for (const resource of resources(photoshop ?? new Uint8Array())) {
    if (resource.id === 0x03ed && resource.data.length === 16 && metadata) {
      const block = resource.bytes.slice();
      const view = new DataView(block.buffer, resource.data.byteOffset - resource.bytes.byteOffset, 16);
      const resolution = metadata.resolution;
      const scale = resolution?.unit === "cm" ? 2.54 : resolution?.unit === "meter" ? 0.0254 : 1;
      // PNG pHYs stores truncated pixels per meter. Keep exact profile values
      // when that is the only difference, including their original display unit.
      if (resolution?.unit === "meter" &&
          Math.trunc(view.getUint32(0) / 65536 / 0.0254) === resolution.x &&
          Math.trunc(view.getUint32(8) / 65536 / 0.0254) === resolution.y) {
        blocks.push(resource.bytes);
        continue;
      }
      const unit = resolution?.unit === "cm" || resolution?.unit === "meter" ? 2 : 1;
      view.setUint32(0, Math.trunc((resolution?.x ?? metadata.density) * scale * 65536));
      view.setUint16(4, unit);
      view.setUint32(8, Math.trunc((resolution?.y ?? metadata.density) * scale * 65536));
      view.setUint16(12, unit);
      blocks.push(block);
    } else if (resource.id !== 0x0404) blocks.push(resource.bytes);
    else if (!written && iptc?.length) {
      blocks.push(resource.data.length === iptc.length && resource.data.every((byte, index) => byte === iptc[index]) ? resource.bytes : jpegIptcPayload(iptc).subarray(14));
      written = true;
    }
  }
  if (!written && iptc?.length) blocks.push(jpegIptcPayload(iptc).subarray(14));
  if (!blocks.length) return;
  const length = blocks.reduce((sum, block) => sum + block.length, 0);
  const payload = new Uint8Array(length);
  let at = 0;
  for (const block of blocks) { payload.set(block, at); at += block.length; }
  return payload;
}

export function jpegPhotoshopPayload(photoshop: Uint8Array | undefined, iptc: Uint8Array | undefined, metadata?: { readonly density: number; readonly resolution?: ImageMetadata["resolution"] }): Uint8Array | undefined {
  const profile = photoshopProfile(photoshop, iptc, metadata);
  if (!profile) return;
  if (profile.length + 14 > 65533) throw new RangeError("Photoshop profile exceeds JPEG APP13 segment limit");
  const payload = new Uint8Array(14 + profile.length);
  payload.set(new TextEncoder().encode("Photoshop 3.0\0"));
  payload.set(profile, 14);
  return payload;
}
