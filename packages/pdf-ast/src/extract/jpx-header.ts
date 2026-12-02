import { PdfError } from "../errors.js";

/** Read only JP2 box boundaries and the codestream SIZ header, never packets or pixels. */
export function* readJpxHeader(size: number, maxOutputBytes = Infinity): Generator<
  { offset: number; length: number },
  { width: number; height: number; components: number; bitsPerComponent: number },
  Uint8Array
> {
  function* read(offset: number, length: number): Generator<{ offset: number; length: number }, DataView, Uint8Array> {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset + length > size)
      throw new PdfError("E_PARSE", "Truncated JPEG 2000 header");
    const bytes = yield { offset, length };
    if (bytes.length !== length) throw new PdfError("E_PARSE", "Truncated JPEG 2000 header");
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  let start = 0, end = size;
  if ((yield* read(0, 2)).getUint16(0) !== 0xff4f) {
    let found = false;
    while (start < size) {
      const box = yield* read(start, 8);
      const type = box.getUint32(4);
      let length = box.getUint32(0), header = 8;
      if (length === 1) {
        const extended = yield* read(start + 8, 8);
        length = extended.getUint32(0) * 4294967296 + extended.getUint32(4); header = 16;
      } else if (length === 0) length = size - start;
      if (!Number.isSafeInteger(length) || length < header || length > size - start)
        throw new PdfError("E_PARSE", "Invalid JPEG 2000 box length");
      if (type === 0x6a703263) { end = start + length; start += header; found = true; break; }
      start += length;
    }
    if (!found) throw new PdfError("E_PARSE", "JPEG 2000 codestream missing");
  }
  if (start + 42 > end) throw new PdfError("E_PARSE", "Truncated JPEG 2000 SIZ header");
  const siz = yield* read(start, 42);
  const length = siz.getUint16(4), components = siz.getUint16(40);
  const x = siz.getUint32(8), y = siz.getUint32(12), ox = siz.getUint32(16), oy = siz.getUint32(20);
  const tx = siz.getUint32(24), ty = siz.getUint32(28), tox = siz.getUint32(32), toy = siz.getUint32(36);
  if (siz.getUint16(0) !== 0xff4f || siz.getUint16(2) !== 0xff51 || !components || length !== 38 + components * 3 || start + 4 + length > end ||
      x <= ox || y <= oy || !tx || !ty || tox > ox || toy > oy || tox + tx <= ox || toy + ty <= oy)
    throw new PdfError("E_PARSE", "Invalid JPEG 2000 SIZ header");
  const width = x - ox, height = y - oy;
  if (!Number.isSafeInteger(width * height) || width * height > Math.floor(maxOutputBytes / 4))
    throw new PdfError("E_LIMIT", "JPEG 2000 output byte limit exceeded");
  let bitsPerComponent = 0;
  for (let i = 0; i < components; i++) {
    const component = yield* read(start + 42 + i * 3, 3);
    const depth = (component.getUint8(0) & 127) + 1;
    if (depth > 38 || !component.getUint8(1) || !component.getUint8(2))
      throw new PdfError("E_PARSE", "Invalid JPEG 2000 component header");
    if (i && depth !== bitsPerComponent) throw new PdfError("E_CAPABILITY", "Mixed JPEG 2000 component depths");
    bitsPerComponent = depth;
  }
  return { width, height, components, bitsPerComponent };
}
