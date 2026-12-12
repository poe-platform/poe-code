import { crc32 } from "@poe-code/office-package";

export function joinBytes(...parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0; for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
}
export function pngChunk(name: string, payload: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(payload.length + 12), view = new DataView(bytes.buffer);
  view.setUint32(0, payload.length); bytes.set(new TextEncoder().encode(name), 4); bytes.set(payload, 8);
  view.setUint32(bytes.length - 4, crc32(bytes.subarray(4, -4))); return bytes;
}
export function rasterPng(width = 1, height = 1, density?: readonly [number, number, number]): Uint8Array {
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height); header.set([8, 6], 8);
  const chunks = [pngChunk("IHDR", header)];
  if (density) { const bytes = new Uint8Array(9), v = new DataView(bytes.buffer); v.setUint32(0, density[0]); v.setUint32(4, density[1]); bytes[8] = density[2]; chunks.push(pngChunk("pHYs", bytes)); }
  // One transparent RGBA pixel, stored DEFLATE block and Adler-32.
  chunks.push(pngChunk("IDAT", Uint8Array.of(120, 1, 1, 5, 0, 250, 255, 0, 0, 0, 0, 0, 0, 5, 0, 1)), pngChunk("IEND", new Uint8Array()));
  return joinBytes(Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10), ...chunks);
}
export function rasterGif(version = "89a"): Uint8Array {
  return joinBytes(new TextEncoder().encode("GIF" + version), Uint8Array.of(1, 0, 1, 0, 128, 0, 0, 0, 0, 0, 255, 255, 255, 44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0, 59));
}
