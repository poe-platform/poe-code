import type { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";

/** Validate the whole section table before exposing any selected data. */
export async function elfRegions(size: number, read: (offset: number, length: number) => Promise<Uint8Array>, session: Session, target: string | undefined): Promise<{ offset: number; length: number }[]> {
  const fallback = () => [{ offset: 0, length: size }];
  if (size < 52) return fallback();
  const bytes = await read(0, Math.min(size, 64));
  if (bytes[0] !== 127 || bytes[1] !== 69 || bytes[2] !== 76 || bytes[3] !== 70 || bytes[6] !== 1) return fallback();
  const wide = bytes[4] === 2;
  if ((!wide && bytes[4] !== 1) || (bytes[5] !== 1 && bytes[5] !== 2) || size < (wide ? 64 : 52)) return fallback();
  const little = bytes[5] === 1;
  let view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, little);
  const u32 = (offset: number) => view.getUint32(offset, little);
  const word = (offset: number) => wide ? Number(view.getBigUint64(offset, little)) : u32(offset);
  const machine = u16(18);
  if (target && !(little && (target === "elf64-x86-64" ? wide && machine === 62 : !wide && machine === 3))) return fallback();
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
    regions.push({ offset, length });
  }
  return regions;
}
