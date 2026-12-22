// Convert only the PCM/float WAV layout produced by audio-ast's encodeWav.
// Reuse its admitted allocation; text and chunk padding retain their byte order.
export function wavToRifx(bytes: Uint8Array, sampleBytes: number): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  bytes[3] = 88; // RIFX
  view.setUint32(4, view.getUint32(4, true));
  for (let offset = 12; offset < bytes.length;) {
    const id = view.getUint32(offset);
    const size = view.getUint32(offset + 4, true);
    view.setUint32(offset + 4, size);
    const start = offset + 8;
    if (id === 0x666d7420) { // fmt
      for (const field of [0, 2, 12, 14])
        view.setUint16(start + field, view.getUint16(start + field, true));
      if (size === 40) {
        for (const field of [16, 18, 24])
          view.setUint16(start + field, view.getUint16(start + field, true));
        view.setUint32(start + 20, view.getUint32(start + 20, true));
      }
      for (const field of [4, 8])
        view.setUint32(start + field, view.getUint32(start + field, true));
    } else if (id === 0x66616374) { // fact
      view.setUint32(start, view.getUint32(start, true));
    } else if (id === 0x4c495354) { // LIST/INFO
      for (let tag = start + 4; tag < start + size;) {
        const length = view.getUint32(tag + 4, true);
        view.setUint32(tag + 4, length);
        tag += 8 + length + length % 2;
      }
    } else if (id === 0x64617461 && sampleBytes > 1) { // data
      for (let sample = start; sample < start + size; sample += sampleBytes)
        for (let left = sample, right = sample + sampleBytes - 1; left < right; left++, right--) {
          const byte = bytes[left]!;
          bytes[left] = bytes[right]!;
          bytes[right] = byte;
        }
    }
    offset = start + size + size % 2;
  }
}
