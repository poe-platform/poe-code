import type { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";

// ELF class, byte order, and optional machine constraint. Generic targets accept
// any architecture with the selected class and byte order.
export const elfTargets: Readonly<Record<string, readonly [number, number, number?]>> = {
  "elf64-x86-64": [2, 1, 62], "elf32-i386": [1, 1, 3],
  "elf32-x86-64": [1, 1, 62], "elf32-iamcu": [1, 1, 6],
  "elf64-little": [2, 1], "elf64-big": [2, 2],
  "elf32-little": [1, 1], "elf32-big": [1, 2],
};

/** Validate the whole section table before exposing any selected data. */
export async function elfRegions(size: number, read: (offset: number, length: number) => Promise<Uint8Array>, session: Session, target: string | undefined, bytes: Uint8Array): Promise<{ offset: number; length: number }[]> {
  const fallback = () => [{ offset: 0, length: size }];
  if (size < 52) return fallback();
  if (bytes[0] !== 127 || bytes[1] !== 69 || bytes[2] !== 76 || bytes[3] !== 70 || bytes[6] !== 1) return fallback();
  const wide = bytes[4] === 2;
  if ((!wide && bytes[4] !== 1) || (bytes[5] !== 1 && bytes[5] !== 2) || size < (wide ? 64 : 52)) return fallback();
  const little = bytes[5] === 1;
  let view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, little);
  const u32 = (offset: number) => view.getUint32(offset, little);
  const word = (offset: number) => wide ? Number(view.getBigUint64(offset, little)) : u32(offset);
  const machine = u16(18);
  if (target) {
    const format = elfTargets[target];
    if (!format || bytes[4] !== format[0] || bytes[5] !== format[1] || format[2] !== undefined && machine !== format[2]) return fallback();
  }
  const table = word(wide ? 40 : 32), stride = u16(wide ? 58 : 46), headerSize = wide ? 64 : 40;
  let count = u16(wide ? 60 : 48);
  const valid = (offset: number, length: number) => Number.isSafeInteger(offset) && Number.isSafeInteger(length) && offset >= 0 && length >= 0 && offset <= size && length <= size - offset;
  if (!table || stride < headerSize || !valid(table, stride)) return fallback();
  if (!count) {
    const first = await read(table, headerSize);
    view = new DataView(first.buffer, first.byteOffset, first.byteLength);
    count = word(wide ? 32 : 20);
  }
  if (!Number.isSafeInteger(count) || !valid(table, count * stride)) return fallback();
  const regions: { offset: number; length: number }[] = [];
  for (let index = 0; index < count; index++) {
    await session.step();
    const header = await read(table + index * stride, headerSize);
    view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    const type = u32(4), flags = word(8);
    if (type === 0 || type === 8 || !Number.isSafeInteger(flags) || Math.floor(flags / 2) % 2 !== 1) continue;
    const offset = word(wide ? 24 : 16), length = word(wide ? 32 : 20);
    if (!valid(offset, length)) return fallback();
    if (length) regions.push({ offset, length });
  }
  return regions.length ? regions : fallback();
}
