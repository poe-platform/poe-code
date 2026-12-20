import type {DocBlock} from "./html.js";

/** MS-DOC PICFAndOfficeArtData: inline picture frame and its embedded PNG blip. */
export function word97Picture(image: NonNullable<NonNullable<DocBlock["styles"]>[number]["image"]>, id: number,
  maximum: number, signal: AbortSignal): Uint8Array {
  signal.throwIfAborted();
  const {bytes, width, height} = image;
  if (image.crop?.some(edge => edge !== 0)) throw new Error("Unsupported Word97 picture crop");
  const x = Math.round(width * 20), y = Math.round(height * 20);
  if (![x, y].every(value => Number.isSafeInteger(value) && value > 0 && value <= 32767))
    throw new Error("Word97 picture dimensions exceed the signed 16-bit twip range");
  // The fixed records take 199 bytes. Bound storage before copying any payload.
  if (bytes.length > maximum - 199) throw new Error("Word97 picture output bytes limit exceeded");
  if (bytes.length < 33 || ![137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82].every((byte, at) => bytes[at] === byte))
    throw new Error("Word97 pictures require an embedded PNG");
  const png = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!png.getUint32(16) || !png.getUint32(20)) throw new Error("Invalid Word97 PNG dimensions");
  let end = false, pixels = false;
  for (let at = 8; at < bytes.length;) {
    signal.throwIfAborted();
    if (at + 12 > bytes.length) throw new Error("Truncated Word97 PNG");
    const size = png.getUint32(at), type = png.getUint32(at + 4);
    if (size > bytes.length - at - 12) throw new Error("Truncated Word97 PNG chunk");
    if (type === 0x49444154) pixels = true; // IDAT.
    at += size + 12;
    if (type === 0x49454e44) { // IEND.
      if (size !== 0 || at !== bytes.length) throw new Error("Invalid Word97 PNG end");
      end = true;
    }
  }
  if (!pixels || !end) throw new Error("Incomplete Word97 PNG");
  const output = new Uint8Array(199 + bytes.length), view = new DataView(output.buffer);
  view.setUint32(0, output.length, true);
  view.setUint16(4, 68, true); // PICF.cbHeader.
  view.setUint16(6, 100, true); // MM_SHAPE.
  view.setUint16(28, x, true); view.setUint16(30, y, true); // dxaGoal, dyaGoal.
  view.setUint16(32, 1000, true); view.setUint16(34, 1000, true); // mx, my, per mille.
  const record = (at: number, flags: number, type: number, size: number) => {
    view.setUint16(at, flags, true); view.setUint16(at + 2, type, true); view.setUint32(at + 4, size, true);
  };
  record(68, 15, 0xf004, 54); // OfficeArtSpContainer.
  record(76, 0x4b2, 0xf00a, 8); // OfficeArtFSP, picture frame (75).
  view.setUint32(84, 1024 + id, true); view.setUint32(88, 0xa00, true); // fHaveAnchor, fHaveSpt.
  record(92, 0x33, 0xf00b, 18); // OfficeArtFOPT, three properties.
  view.setUint16(100, 0x4104, true); view.setUint32(102, 1, true); // pib, first embedded blip.
  view.setUint16(106, 0x01bf, true); view.setUint32(108, 0x00100010, true); // No line.
  view.setUint16(112, 0x01ff, true); view.setUint32(114, 0x00080000, true); // No shadow.
  record(118, 0, 0xf010, 4); view.setUint32(126, 0x80000000, true); // Inline client anchor.
  record(130, 0x62, 0xf007, 61 + bytes.length); // OfficeArtFBSE, PNG.
  output[138] = 6; output[139] = 6; // btWin32, btMacOS.
  // A document-local identifier shared by the BSE and its blip (no deduplication).
  view.setUint32(140, id, true);
  view.setUint16(156, 255, true); // tag.
  view.setUint32(158, 25 + bytes.length, true); view.setUint32(162, 1, true); // size, cRef.
  record(174, 0x6e00, 0xf01e, 17 + bytes.length); // OfficeArtBlipPNG, one UID.
  view.setUint32(182, id, true); output[198] = 255;
  for (let at = 0; at < bytes.length; at += 65536) {
    signal.throwIfAborted(); output.set(bytes.subarray(at, at + 65536), 199 + at);
  }
  return output;
}
