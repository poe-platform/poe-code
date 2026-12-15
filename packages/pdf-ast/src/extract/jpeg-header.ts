import { PdfError } from "../errors.js";

/** Read frame/scan headers with bounded scratch, skipping tables and APP data.
 * Entropy data belongs to the pixel decoder. DNL images still need that decoder
 * to discover their height after the first scan. Unusual/malformed headers
 * fall back to its existing recovery and validation. */
export function* readJpegHeader(size: number, maxOutputBytes: number): Generator<
  { offset: number; length: number },
  { width: number; height: number; components: number } | undefined,
  Uint8Array
> {
  function* read(offset: number, length: number): Generator<{ offset: number; length: number }, DataView, Uint8Array> {
    if (offset < 0 || offset + length > size) throw new PdfError("E_PARSE", "Truncated JPEG header");
    const bytes = yield { offset, length };
    if (bytes.length !== length) throw new PdfError("E_PARSE", "Truncated JPEG header");
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  try {
    let offset = 0;
    // Match the pixel decoder's tolerance for leading bytes before SOI.
    while ((yield* read(offset, 2)).getUint16(0) !== 0xffd8) offset++;
    offset += 2;
    let frame: { width: number; height: number; components: number } | undefined;
    const ids: number[] = [];
    for (;;) {
      let marker = (yield* read(offset, 2)).getUint16(0);
      while (marker === 0xffff) marker = (yield* read(++offset, 2)).getUint16(0);
      offset += 2;
      if (marker === 0xffd9) throw new PdfError("E_PARSE", "JPEG scan header missing");
      if (marker < 0xffc0 || marker === 0xffd8) throw new PdfError("E_PARSE", "Invalid JPEG header marker");
      const length = (yield* read(offset, 2)).getUint16(0);
      if (length < 2 || length > size - offset) throw new PdfError("E_PARSE", "Invalid JPEG header length");
      if (marker === 0xffc0 || marker === 0xffc1 || marker === 0xffc2) {
        if (frame || length < 8) throw new PdfError("E_PARSE", "Invalid JPEG frame header");
        const header = yield* read(offset + 2, 6);
        const height = header.getUint16(1), width = header.getUint16(3), components = header.getUint8(5);
        if (![1, 3, 4].includes(components)) throw new PdfError("E_CAPABILITY", "Unsupported JPEG component count");
        if (length !== 8 + components * 3 || !width) throw new PdfError("E_PARSE", "Invalid JPEG frame header");
        if (!height) return undefined;
        if (width * height > Math.floor(maxOutputBytes / 4)) throw new PdfError("E_LIMIT", "JPEG output byte limit exceeded");
        for (let i = 0; i < components; i++) {
          const component = yield* read(offset + 8 + i * 3, 3);
          const id = component.getUint8(0), sampling = component.getUint8(1);
          if (ids.includes(id) || !(sampling >> 4) || !(sampling & 15)) throw new PdfError("E_PARSE", "Invalid JPEG component header");
          ids.push(id);
        }
        frame = { width, height, components };
      } else if (marker === 0xffda) {
        if (!frame || length < 6) throw new PdfError("E_PARSE", "Invalid JPEG scan header");
        const count = (yield* read(offset + 2, 1)).getUint8(0);
        if (!count || count > frame.components || length !== 6 + 2 * count) throw new PdfError("E_PARSE", "Invalid JPEG scan header");
        for (let i = 0; i < count; i++) {
          if (!ids.includes((yield* read(offset + 3 + i * 2, 1)).getUint8(0))) throw new PdfError("E_PARSE", "Invalid JPEG scan component");
        }
        // Streaming callers also need the complete declared scan header.
        yield* read(offset + length - 3, 3);
        return frame;
      } else if (!(marker >= 0xffe0 && marker <= 0xffef) && ![0xfffe, 0xffdb, 0xffc4, 0xffdd].includes(marker)) {
        throw new PdfError("E_CAPABILITY", "Unsupported JPEG header marker");
      }
      offset += length;
    }
  } catch (error) {
    if (error instanceof PdfError && (error.code === "E_PARSE" || error.code === "E_CAPABILITY")) return undefined;
    throw error;
  }
}
