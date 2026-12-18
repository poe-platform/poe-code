function ebmlInteger(bytes: Uint8Array, offset: number, retainMarker = false): { value: number; width: number } | undefined {
  const first = bytes[offset];
  if (!first) return undefined;
  let marker = 128, width = 1;
  while (!(first & marker)) { marker >>= 1; width++; }
  if (offset + width > bytes.length) return undefined;
  let value = retainMarker ? first : first & (marker - 1);
  for (let index = 1; index < width; index++) value = value * 256 + bytes[offset + index]!;
  if (!Number.isSafeInteger(value) || !retainMarker && value === 2 ** (7 * width) - 1) return undefined;
  return { value, width };
}

export function ebmlMimeType(bytes: Uint8Array): string | undefined {
  const header = ebmlInteger(bytes, 4);
  if (!header) return undefined;
  let offset = 4 + header.width;
  const end = Math.min(bytes.length, offset + header.value, 4096);
  while (offset < end) {
    const identifier = ebmlInteger(bytes, offset, true);
    if (!identifier) return undefined;
    offset += identifier.width;
    const size = ebmlInteger(bytes, offset);
    if (!size) return undefined;
    offset += size.width;
    if (size.value > end - offset) return undefined;
    if (identifier.value === 0x4282) {
      const docType = new TextDecoder().decode(bytes.subarray(offset, offset + size.value)).split("\0", 1)[0];
      if (docType === "webm") return "video/webm";
      if (docType === "matroska") return "video/x-matroska";
      return undefined;
    }
    offset += size.value;
  }
  return undefined;
}

