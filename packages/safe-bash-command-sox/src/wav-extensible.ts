// SoX 14.4.2 wav.c: PCM above 16 bits or two channels uses extensible fmt
// and fact. Keep this policy local; audio-ast's other callers retain their layout.
// The caller admits the extra 36 bytes and the copy before encoding.
export function extendPcmWav(classic: Uint8Array, frames: number): Uint8Array {
  const bytes = new Uint8Array(classic.length + 36);
  bytes.set(classic.subarray(0, 36));
  bytes.set(classic.subarray(36), 72);
  const view = new DataView(bytes.buffer);
  const channels = view.getUint16(22, true);
  const bits = view.getUint16(34, true);
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(16, 40, true);
  view.setUint16(20, 0xfffe, true);
  view.setUint16(36, 22, true);
  view.setUint16(38, bits, true);
  // SoX leaves other channel counts unassigned.
  const masks: Record<number, number> = { 1: 4, 2: 3, 4: 0x33, 6: 0x3f, 8: 0x63f };
  view.setUint32(40, masks[channels] ?? 0, true);
  bytes.set([1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113], 44);
  view.setUint32(60, 0x66616374); // fact
  view.setUint32(64, 4, true);
  view.setUint32(68, frames, true);
  return bytes;
}
