function ebmlInteger(bytes: Uint8Array, offset: number, retainMarker = false): { value: number; width: number } | undefined {
  const first = bytes[offset];
  if (!first) return undefined;
  let marker = 128, width = 1;
  while (!(first & marker)) { marker >>= 1; width++; }
  if (offset + width > bytes.length) return undefined;
  let value = retainMarker ? first : first & (marker - 1);
  for (let index = 1; index < width; index++) value = value * 256 + bytes[offset + index]!;
  if (!retainMarker && value === 2 ** (7 * width) - 1) return { value: Infinity, width };
  if (!Number.isSafeInteger(value)) return undefined;
  return { value, width };
}

function ebmlElement(bytes: Uint8Array, offset: number): { id: number; start: number; end: number } | undefined {
  const id = ebmlInteger(bytes, offset, true);
  if (!id || id.width > 4) return undefined;
  const size = ebmlInteger(bytes, offset + id.width);
  if (!size) return undefined;
  const start = offset + id.width + size.width;
  return { id: id.value, start, end: start + size.value };
}

function matroskaAudio(bytes: Uint8Array, offset: number): boolean {
  const segment = ebmlElement(bytes, offset);
  if (segment?.id !== 0x18538067) return false;
  const end = Math.min(segment.end, bytes.length);
  offset = segment.start;
  while (offset < end) {
    const element = ebmlElement(bytes, offset);
    if (!element || element.end > end) return false;
    if (element.id === 0x1654ae6b) {
      let audio = false;
      for (let entryOffset = element.start; entryOffset < element.end;) {
        const entry = ebmlElement(bytes, entryOffset);
        if (!entry || entry.end > element.end) return false;
        if (entry.id === 0xae) {
          let type: number | undefined;
          for (let fieldOffset = entry.start; fieldOffset < entry.end;) {
            const field = ebmlElement(bytes, fieldOffset);
            if (!field || field.end > entry.end) return false;
            if (field.id === 0x83) {
              if (type !== undefined || field.end === field.start || field.end - field.start > 8) return false;
              type = 0;
              for (let index = field.start; index < field.end; index++) type = type * 256 + bytes[index]!;
            }
            fieldOffset = field.end;
          }
          if (!type || type === 1) return false;
          if (type === 2) audio = true;
        }
        entryOffset = entry.end;
      }
      return audio;
    }
    offset = element.end;
  }
  return false;
}

export function ebmlMimeType(bytes: Uint8Array): string | undefined {
  // A view bounds every read without copying the supplied file or scanning media payloads.
  bytes = bytes.subarray(0, 4096);
  const header = ebmlInteger(bytes, 4);
  if (!header || !Number.isFinite(header.value)) return undefined;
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
      if (docType === "matroska") return matroskaAudio(bytes, 4 + header.width + header.value) ? "audio/matroska" : "video/x-matroska";
      return undefined;
    }
    offset += size.value;
  }
  return undefined;
}

