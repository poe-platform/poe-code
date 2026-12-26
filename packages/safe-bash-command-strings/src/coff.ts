import type { Session } from "safe-bash-text-stream-engine/stream-inspection/shared";

export const coffTargets: Readonly<Record<string, readonly [number, "object" | "image" | "bigobj"]>> = {
  "pe-i386": [0x14c, "object"], "pe-x86-64": [0x8664, "object"],
  "pei-i386": [0x14c, "image"], "pei-x86-64": [0x8664, "image"],
  "pe-bigobj-x86-64": [0x8664, "bigobj"],
};

/** Select BFD's SEC_ALLOC | SEC_LOAD | SEC_HAS_CONTENTS sections. */
export async function coffRegions(size: number, read: (offset: number, length: number) => Promise<Uint8Array>, session: Session, target: string | undefined, bytes: Uint8Array): Promise<{ offset: number; length: number }[]> {
  const fallback = () => [{ offset: 0, length: size }];
  const valid = (offset: number, length: number) => Number.isSafeInteger(offset) && Number.isSafeInteger(length) && offset >= 0 && length >= 0 && offset <= size && length <= size - offset;
  let view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let kind: "object" | "image" | "bigobj" = "object", header = 0;
  if (view.getUint16(0, true) === 0x5a4d) {
    if (bytes.length < 64) return fallback();
    const signature = view.getUint32(60, true);
    if (!valid(signature, 24)) return fallback();
    bytes = await read(signature, 24);
    view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== 0x4550) return fallback();
    kind = "image"; header = signature + 4;
    view = new DataView(bytes.buffer, bytes.byteOffset + 4, 20);
  } else if (view.getUint32(0, true) === 0xffff0000) {
    if (bytes.length < 56 || view.getUint16(4, true) < 2
      || ![0xc7, 0xa1, 0xba, 0xd1, 0xee, 0xba, 0xa9, 0x4b, 0xaf, 0x20, 0xfa, 0xf6, 0x6a, 0xa4, 0xdc, 0xb8].every((byte, index) => bytes[12 + index] === byte)) return fallback();
    kind = "bigobj";
  }
  const big = kind === "bigobj", machine = view.getUint16(big ? 6 : 0, true);
  if (machine !== 0x14c && machine !== 0x8664 || big && machine !== 0x8664) return fallback();
  if (target) {
    const format = coffTargets[target];
    if (!format || machine !== format[0] || kind !== format[1]) return fallback();
  }
  const count = big ? view.getUint32(44, true) : view.getUint16(2, true);
  const optional = big ? 0 : view.getUint16(16, true);
  const table = header + (big ? 56 : 20) + optional;
  if (!valid(table, count * 40)) return fallback();
  if (kind === "image") {
    if (optional < (machine === 0x14c ? 96 : 112)) return fallback();
    const magic = await read(header + 20, 2);
    if (new DataView(magic.buffer, magic.byteOffset, magic.byteLength).getUint16(0, true) !== (machine === 0x14c ? 0x10b : 0x20b)) return fallback();
  }
  const symbols = view.getUint32(big ? 48 : 8, true), symbolCount = view.getUint32(big ? 52 : 12, true);
  const strings = symbols + symbolCount * (big ? 20 : 18);
  let stringSize: number | undefined;
  const regions: { offset: number; length: number }[] = [];
  for (let index = 0; index < count; index++) {
    await session.step();
    const section = await read(table + index * 40, 40);
    view = new DataView(section.buffer, section.byteOffset, section.byteLength);
    let name = new TextDecoder().decode(section.subarray(0, 8)).split("\0")[0]!;
    if (name.startsWith("/")) {
      // COFF long section names point into the symbol string table. Read only
      // the prefix needed to classify debug sections, never the whole table.
      const digits = name.slice(1);
      if (!digits.length || [...digits].some(digit => digit < "0" || digit > "9")) return fallback();
      const offset = Number(digits);
      if (stringSize === undefined) {
        if (!symbols || !valid(strings, 4)) return fallback();
        const length = await read(strings, 4);
        stringSize = new DataView(length.buffer, length.byteOffset, length.byteLength).getUint32(0, true);
        if (stringSize < 4 || !valid(strings, stringSize)) return fallback();
      }
      if (offset < 4 || offset >= stringSize) return fallback();
      name = new TextDecoder().decode(await read(strings + offset, Math.min(18, stringSize - offset))).split("\0")[0]!;
    }
    const flags = view.getUint32(36, true);
    const debug = [".debug", ".zdebug", ".stab", ".gnu.linkonce.wi.", ".gnu.linkonce.wt.", ".gnu_debuglink", ".gnu_debugaltlink"].some(prefix => name.startsWith(prefix));
    if (!(flags & 0x20) && (!(flags & 0x40) || debug)) continue;
    const offset = view.getUint32(20, true);
    let length = view.getUint32(16, true);
    // PE raw data is file-aligned; VirtualSize can exclude its trailing padding.
    const virtualSize = view.getUint32(8, true);
    if (kind === "image" && virtualSize && virtualSize < length) length = virtualSize;
    if (!offset || !length) continue;
    if (!valid(offset, length)) return fallback();
    regions.push({ offset, length });
  }
  return regions.length ? regions : fallback();
}
