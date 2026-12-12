/** Decode one bounded source chunk, carrying a split hexadecimal byte. */
export function rtfPictureHex(bytes: Uint8Array, nibble: number) {
  const decoded = new Uint8Array(Math.ceil(bytes.length / 2));
  let length = 0;
  for (const byte of bytes) {
    if (byte === 32 || byte === 9 || byte === 13 || byte === 10) continue;
    const value = byte >= 48 && byte <= 57 ? byte - 48 : byte >= 65 && byte <= 70 ? byte - 55 : byte >= 97 && byte <= 102 ? byte - 87 : -1;
    if (value < 0) throw new Error("Invalid RTF PNG hexadecimal payload");
    if (nibble < 0) nibble = value;
    else { decoded[length++] = nibble * 16 + value; nibble = -1; }
  }
  return {bytes: decoded.subarray(0, length), nibble};
}

export function rtfPictureSize(header: Uint8Array, width: number, height: number, scaleX: number, scaleY: number, cropTwips: readonly [number, number, number, number]) {
  if (header.length < 24) throw new Error("Truncated RTF PNG picture");
  if (![137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => header[index] === byte)) throw new Error("Invalid RTF PNG signature");
  const dimensions = new DataView(header.buffer, header.byteOffset, header.byteLength);
  width ||= dimensions.getUint32(16) * 15; height ||= dimensions.getUint32(20) * 15;
  if (!width || !height) throw new Error("Invalid RTF PNG dimensions");
  // Crop distances refer to the PNG's natural 96-dpi size, independently
  // of the authored goal rectangle.
  const naturalWidth = dimensions.getUint32(16) * 15, naturalHeight = dimensions.getUint32(20) * 15;
  if (!naturalWidth || !naturalHeight || cropTwips[0] + cropTwips[2] >= naturalWidth || cropTwips[1] + cropTwips[3] >= naturalHeight) throw new Error("Invalid RTF picture crop rectangle");
  const crop: [number, number, number, number] = [cropTwips[0] / naturalWidth * 100000, cropTwips[1] / naturalHeight * 100000, cropTwips[2] / naturalWidth * 100000, cropTwips[3] / naturalHeight * 100000];
  // RTF subtracts crop distances before scaling only on non-default axes.
  if (scaleX !== 100) width -= cropTwips[0] + cropTwips[2];
  if (scaleY !== 100) height -= cropTwips[1] + cropTwips[3];
  return {crop, width: width / 20 * scaleX / 100, height: height / 20 * scaleY / 100};
}
