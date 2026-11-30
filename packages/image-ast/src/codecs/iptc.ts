/** TIFF LONG fields are sometimes word-swapped; IIM itself is always byte ordered. */
export function normalizeTiffIptc(bytes: Uint8Array, type: number): Uint8Array {
  if (type === 4 && bytes[0] !== 0x1c && bytes[3] === 0x1c) {
    for (let at = 0; at + 4 <= bytes.length; at += 4) bytes.subarray(at, at + 4).reverse();
  }
  return bytes;
}

export function readJpegIptc(payload: Uint8Array): Uint8Array | undefined {
  if (new TextDecoder().decode(payload.subarray(0, 14)) !== "Photoshop 3.0\0") return;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  for (let at = 14; at + 12 <= payload.length;) {
    if (view.getUint32(at) !== 0x3842494d) return; // 8BIM
    const id = view.getUint16(at + 4), nameSize = payload[at + 6]! + 1;
    const sizeAt = at + 6 + nameSize + (nameSize % 2);
    if (sizeAt + 4 > payload.length) return;
    const length = view.getUint32(sizeAt), start = sizeAt + 4;
    if (length > payload.length - start) return;
    if (id === 0x0404 && length) return payload.slice(start, start + length);
    at = start + length + (length % 2);
  }
}

export function jpegIptcPayload(iptc: Uint8Array): Uint8Array {
  const length = 26 + iptc.length + (iptc.length % 2);
  if (length > 65533) throw new RangeError("IPTC profile exceeds JPEG APP13 segment limit");
  const payload = new Uint8Array(length), view = new DataView(payload.buffer);
  payload.set(new TextEncoder().encode("Photoshop 3.0\0"));
  view.setUint32(14, 0x3842494d); // 8BIM
  view.setUint16(18, 0x0404); // IPTC-NAA, followed by an empty padded Pascal name
  view.setUint32(22, iptc.length);
  payload.set(iptc, 26);
  return payload;
}
