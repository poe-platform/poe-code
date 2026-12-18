import {decode} from "jpeg-js";

// Validate the complete stream before handing the original DCT bytes to PDF readers.
export function validateJpeg(bytes: Uint8Array, pixels: number, memory: number, fail: (message: string) => never, work: (amount: number) => void): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let cursor = 2; let frames = 0; let scans = 0; let complete = false;
  const components = new Set<number>(); const scanned = new Set<number>();
  let progressive = false;
  while (cursor < bytes.length) {
    work(1);
    if (bytes[cursor++] !== 255) fail("Invalid JPEG marker");
    while (bytes[cursor] === 255) {cursor++; work(1);}
    const marker = bytes[cursor++];
    if (marker === 217) {complete = true; break;}
    if (marker === undefined || marker === 0 || marker === 216 || marker >= 208 && marker <= 215 || cursor + 2 > bytes.length) fail("Invalid JPEG marker");
    const length = view.getUint16(cursor);
    if (length < 2 || cursor + length > bytes.length) fail("Invalid JPEG segment");
    if ([192,193,194].includes(marker)) {
      if (++frames !== 1) fail("Multiple JPEG frames");
      if (length < 8) fail("Invalid JPEG frame");
      const channels = bytes[cursor + 7]!;
      progressive = marker === 194;
      for (let i = 0; i < channels; i++) {
        const id = bytes[cursor + 8 + i * 3]!;
        if (components.has(id)) fail("Duplicate JPEG component");
        components.add(id);
        const sampling = bytes[cursor + 9 + i * 3]!;
        if (!(sampling >> 4) || (sampling >> 4) > 4 || !(sampling & 15) || (sampling & 15) > 4) fail("Invalid JPEG sampling");
      }
    }
    if (marker !== 218) {cursor += length; continue;}
    const channels = bytes[cursor + 2]!;
    if (frames !== 1 || !channels || channels > 4 || length !== 6 + channels * 2) fail("Invalid JPEG scan");
    const selected = new Set<number>();
    const spectralStart = bytes[cursor + length - 3]!;
    const spectralEnd = bytes[cursor + length - 2]!;
    const approximation = bytes[cursor + length - 1]!;
    if (!progressive && (spectralStart !== 0 || spectralEnd !== 63 || approximation !== 0)) fail("Invalid sequential JPEG scan");
    for (let i = 0; i < channels; i++) {
      const id = bytes[cursor + 3 + i * 2]!;
      if (!components.has(id) || selected.has(id)) fail("Invalid JPEG scan component");
      selected.add(id);
      if (spectralStart === 0 && approximation >> 4 === 0) scanned.add(id);
    }
    work(pixels);
    scans++; cursor += length;
    let entropy = 0;
    while (cursor < bytes.length) {
      work(1);
      if (bytes[cursor] !== 255) {cursor++; entropy++; continue;}
      const next = bytes[cursor + 1];
      if (next === 0) {cursor += 2; entropy++; continue;}
      if (next !== undefined && next >= 208 && next <= 215) {cursor += 2; continue;}
      break;
    }
    if (!entropy) fail("Missing JPEG scan data");
  }
  if (!complete || frames !== 1 || !scans || scanned.size !== components.size) fail("Incomplete JPEG image");
  try {
    decode(bytes, {useTArray: true, formatAsRGBA: false, tolerantDecoding: false,
      maxResolutionInMP: (pixels + 1) / 1_000_000, maxMemoryUsageInMB: memory / 1048576});
  } catch {fail("Invalid JPEG scan data");}
}
