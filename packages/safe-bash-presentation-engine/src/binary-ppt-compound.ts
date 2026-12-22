import { OfficeError } from "./errors.js";
import type { SelectionContext } from "./selectors.js";

export function isCompoundPresentation(bytes: Uint8Array): boolean {
  return [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((byte, index) => bytes[index] === byte);
}

/** Preserve the original CFB allocation and directory metadata. No stream reserialization. */
export function openBinaryPresentation(bytes: Uint8Array, context: SelectionContext) {
  const fail = (message: string): never => { throw new OfficeError("unsupported-profile", message, "admit"); };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const check = () => context.signal?.throwIfAborted();
  const u32 = (at: number) => view.getUint32(at, true);
  if (bytes.length > context.limits.maxBytes || bytes.length > context.archiveLimits.maxArchiveBytes)
    throw new OfficeError("resource-limit", "Binary PPT input exceeds byte limits.", "admit");
  if (bytes.length < 512 || !isCompoundPresentation(bytes)) fail("Invalid binary PPT compound file.");
  if (view.getUint16(26, true) !== 3 || view.getUint16(28, true) !== 0xfffe || view.getUint16(30, true) !== 9
    || view.getUint16(32, true) !== 6 || u32(56) !== 4096 || u32(72) !== 0 || bytes.length % 512 !== 0)
    fail("Binary PPT editing requires a version 3 compound file without extended DIFAT.");
  const sectorCount = bytes.length / 512 - 1, fatCount = u32(44), used = new Set<number>();
  if (!fatCount || fatCount > 109) fail("Unsupported binary PPT FAT.");
  const fatSectors: number[] = [], fat: number[] = [];
  for (let i = 0; i < fatCount; i++) {
    const id = u32(76 + i * 4);
    if (id >= sectorCount || used.has(id)) fail("Invalid binary PPT FAT sector.");
    used.add(id); fatSectors.push(id);
    for (let j = 0; j < 128; j++) fat.push(u32((id + 1) * 512 + j * 4));
  }
  if (fat.length < sectorCount || fatSectors.some(id => fat[id] !== 0xfffffffd)) fail("Invalid binary PPT FAT allocation.");
  function chain(start: number, table: number[], occupied: Set<number>, count: number): number[] {
    const result: number[] = [];
    while (start !== 0xfffffffe) {
      check();
      if (start >= count || start >= table.length || occupied.has(start)) fail("Invalid or overlapping binary PPT sector chain.");
      occupied.add(start); result.push(start); start = table[start]!;
    }
    return result;
  }
  const directorySectors = chain(u32(48), fat, used, sectorCount);
  if (!directorySectors.length || directorySectors.length * 4 > context.xmlLimits.maxNodes) fail("Binary PPT directory limit exceeded.");
  const directoryOffsets = directorySectors.flatMap(id => [0, 128, 256, 384].map(offset => (id + 1) * 512 + offset));
  const root = directoryOffsets[0]!;
  if (bytes[root + 66] !== 5 || u32(root + 124) !== 0) fail("Invalid binary PPT root directory.");
  const miniStream = chain(u32(root + 116), fat, used, sectorCount);
  if (miniStream.length !== Math.ceil(u32(root + 120) / 512)) fail("Invalid binary PPT mini stream.");
  const miniFatSectors = chain(u32(60), fat, used, sectorCount);
  if (miniFatSectors.length !== u32(64)) fail("Invalid binary PPT mini FAT.");
  const miniFat = miniFatSectors.flatMap(id => Array.from({ length: 128 }, (_, i) => u32((id + 1) * 512 + i * 4)));
  const miniUsed = new Set<number>();
  const streams = new Map<string, { offset: number; size: number; sectors: number[]; blocks: number[]; blockSize: number }>();
  // Nested storages and duplicate names need a full directory-tree editor; fail before writing.
  for (const offset of directoryOffsets.slice(1)) {
    check();
    const type = bytes[offset + 66];
    if (type === 0) continue;
    if (type !== 2 || u32(offset + 124) !== 0) fail("Binary PPT editing does not support nested compound storages.");
    const nameLength = view.getUint16(offset + 64, true);
    if (nameLength < 2 || nameLength > 64 || nameLength % 2 || view.getUint16(offset + nameLength - 2, true) !== 0)
      fail("Invalid binary PPT stream name.");
    const name = new TextDecoder("utf-16le", { fatal: true }).decode(bytes.subarray(offset, offset + nameLength - 2));
    if (streams.has(name)) fail("Duplicate binary PPT stream.");
    const size = u32(offset + 120), mini = size < 4096, blockSize = mini ? 64 : 512;
    const sectors = size ? chain(u32(offset + 116), mini ? miniFat : fat, mini ? miniUsed : used,
      mini ? Math.floor(u32(root + 120) / 64) : sectorCount) : [];
    if (sectors.length !== Math.ceil(size / blockSize)) fail("Invalid binary PPT stream length.");
    const blocks = sectors.map(id => mini ? (miniStream[Math.floor(id / 8)]! + 1) * 512 + id % 8 * 64 : (id + 1) * 512);
    streams.set(name, { offset, size, sectors, blocks, blockSize });
  }
  function read(name: string): Uint8Array {
    const stream = streams.get(name);
    if (!stream) return fail("Missing binary PPT stream: " + name);
    if (stream.size > context.archiveLimits.maxEntryBytes)
      throw new OfficeError("resource-limit", "Binary PPT stream exceeds byte limits.", "admit");
    const result = new Uint8Array(stream.size);
    stream.blocks.forEach((at, i) => result.set(bytes.subarray(at, at + Math.min(stream.blockSize, stream.size - i * stream.blockSize)), i * stream.blockSize));
    return result;
  }
  return {
    read,
    save(document: Uint8Array, currentUser: Uint8Array): Uint8Array {
      check();
      const doc = streams.get("PowerPoint Document")!, user = streams.get("Current User")!;
      if (doc.blockSize !== 512 || document.length < 4096 || currentUser.length !== user.size)
        return fail("Binary PPT editing cannot change stream allocation classes.");
      const required = Math.ceil(document.length / 512), sectors = doc.sectors.slice(0, required);
      let outputSectors = sectorCount;
      for (let id = 0; sectors.length < required && id < fat.length; id++) {
        check();
        if (fat[id] !== 0xffffffff || used.has(id)) continue;
        sectors.push(id); outputSectors = Math.max(outputSectors, id + 1);
      }
      if (sectors.length !== required) return fail("Binary PPT edit requires additional FAT capacity.");
      const size = (outputSectors + 1) * 512;
      if (size > context.limits.maxBytes || size > context.archiveLimits.maxArchiveBytes)
        throw new OfficeError("resource-limit", "Binary PPT output exceeds byte limits.", "publish");
      const output = new Uint8Array(size); output.set(bytes);
      const out = new DataView(output.buffer);
      const setFat = (id: number, value: number) => out.setUint32((fatSectors[Math.floor(id / 128)]! + 1) * 512 + id % 128 * 4, value, true);
      for (const id of doc.sectors.slice(required)) setFat(id, 0xffffffff);
      sectors.forEach((id, i) => {
        check();
        setFat(id, sectors[i + 1] ?? 0xfffffffe);
        output.set(document.subarray(i * 512, (i + 1) * 512), (id + 1) * 512);
      });
      out.setUint32(doc.offset + 116, sectors[0]!, true);
      out.setUint32(doc.offset + 120, document.length, true);
      user.blocks.forEach((at, i) => output.set(currentUser.subarray(i * user.blockSize, (i + 1) * user.blockSize), at));
      return output;
    }
  };
}
