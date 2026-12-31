import type { GeometryBudget } from "./geometry-budget.js";

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

/** Read the bounded ZIP container used by 3MF and AMF. No paths reach a filesystem. */
export async function readZip(bytes: Uint8Array, maximum: number, budget: GeometryBudget): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), files = new Map<string, Uint8Array>();
  const uint64 = (offset: number): number => {
    if (offset < 0 || offset + 8 > bytes.length) throw new TypeError("truncated ZIP64 field");
    const value = view.getBigUint64(offset, true);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("ZIP64 value exceeds safe integer range");
    return Number(value);
  };
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) {
    if (budget.step()) await new Promise<void>(resolve => setTimeout(resolve, 0));
    if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
  }
  if (end < 0 || end < bytes.length - 65557) throw new TypeError("invalid ZIP directory");
  let count = view.getUint16(end + 10, true), size = view.getUint32(end + 12, true);
  let offset = view.getUint32(end + 16, true), total = 0, directoryEnd = end;
  if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true) || count !== view.getUint16(end + 8, true))
    throw new TypeError("unsupported ZIP directory");
  if (end >= 20 && view.getUint32(end - 20, true) === 0x07064b50) {
    const record = uint64(end - 12);
    if (view.getUint32(end - 16, true) || view.getUint32(end - 4, true) !== 1 || record + 56 > end - 20 || view.getUint32(record, true) !== 0x06064b50)
      throw new TypeError("invalid ZIP64 directory");
    if (record + 12 + uint64(record + 4) !== end - 20 || view.getUint32(record + 16, true) || view.getUint32(record + 20, true) || uint64(record + 24) !== uint64(record + 32))
      throw new TypeError("unsupported ZIP64 directory");
    count = uint64(record + 32); size = uint64(record + 40); offset = uint64(record + 48); directoryEnd = record;
  }
  if (offset + size !== directoryEnd || count > Math.floor(size / 46)) throw new TypeError("invalid ZIP directory size");
  for (let entry = 0; entry < count; entry++) {
    if (budget.step()) await new Promise<void>(resolve => setTimeout(resolve, 0));
    budget.allocate(1, 0);
    if (offset + 46 > directoryEnd || view.getUint32(offset, true) !== 0x02014b50) throw new TypeError("invalid ZIP entry");
    const flags = view.getUint16(offset + 8, true), method = view.getUint16(offset + 10, true), crc = view.getUint32(offset + 16, true);
    let compressed = view.getUint32(offset + 20, true), length = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true), extra = view.getUint16(offset + 30, true), comment = view.getUint16(offset + 32, true);
    let local = view.getUint32(offset + 42, true);
    if (flags & 1 || ![0, 8].includes(method) || view.getUint16(offset + 34, true))
      throw new TypeError("unsupported ZIP entry encoding");
    const extraStart = offset + 46 + nameLength, extraEnd = extraStart + extra;
    if (extraEnd + comment > directoryEnd) throw new TypeError("truncated ZIP extra data");
    for (let field = extraStart; field < extraEnd;) {
      if (field + 4 > extraEnd) throw new TypeError("truncated ZIP extra field");
      const tag = view.getUint16(field, true), next = field + 4 + view.getUint16(field + 2, true);
      if (next > extraEnd) throw new TypeError("ZIP extra field exceeds entry");
      if (tag === 1) {
        let value = field + 4;
        for (const key of ["length", "compressed", "local"] as const) {
          if ((key === "length" ? length : key === "compressed" ? compressed : local) !== 0xffffffff) continue;
          if (value + 8 > next) throw new TypeError("truncated ZIP64 entry");
          const decoded = uint64(value); value += 8;
          if (key === "length") length = decoded; else if (key === "compressed") compressed = decoded; else local = decoded;
        }
      }
      field = next;
    }
    if (local + 30 > offset || view.getUint32(local, true) !== 0x04034b50)
      throw new TypeError("truncated ZIP entry");
    const name = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    if (!name || files.has(name) || name.includes("\0")) throw new TypeError("invalid or duplicate ZIP part name");
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + compressed > offset || view.getUint16(local + 8, true) !== method) throw new TypeError("ZIP entry data exceeds container");
    total += length;
    if (total > maximum) throw new RangeError("asset byte limit exceeded");
    let output: Uint8Array;
    if (method === 0) {
      if (compressed !== length) throw new TypeError("invalid stored ZIP entry length");
      output = bytes.slice(start, start + length);
    } else {
      output = new Uint8Array(length);
      const reader = new Blob([bytes.slice(start, start + compressed)]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const signal = budget.options.signal, abort = (): void => { void reader.cancel(signal?.reason).catch(() => {}); };
      signal?.addEventListener("abort", abort, { once: true });
      let position = 0;
      try {
        signal?.throwIfAborted();
        for (;;) {
          const next = await reader.read(); signal?.throwIfAborted();
          if (next.done) break;
          if (position + next.value.length > length) throw new RangeError("ZIP inflated data exceeds declared size");
          output.set(next.value, position); position += next.value.length;
          if (budget.step(next.value.length)) await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
        if (position !== length) throw new TypeError("truncated ZIP entry data");
      } finally { signal?.removeEventListener("abort", abort); await reader.cancel().catch(() => {}); reader.releaseLock(); }
    }
    let checksum = 0xffffffff;
    for (const byte of output) {
      if (budget.step()) await new Promise<void>(resolve => setTimeout(resolve, 0));
      checksum = (checksum >>> 8) ^ crcTable[(checksum ^ byte) & 255]!;
    }
    if (((checksum ^ 0xffffffff) >>> 0) !== crc) throw new TypeError("ZIP checksum mismatch");
    files.set(name, output); offset += 46 + nameLength + extra + comment;
  }
  if (offset !== directoryEnd) throw new TypeError("invalid ZIP directory size");
  return files;
}

/** Stored entries keep model export portable and reproducible. */
export function* writeZip(files: Map<string, Uint8Array>, maximum: number, budget: GeometryBudget): Generator<void, Uint8Array> {
  const entries = [...files].map(([name, bytes]) => ({ name: new TextEncoder().encode(name), bytes, crc: 0, offset: 0 }));
  let size = 22;
  if (entries.length >= 65535) throw new RangeError("ZIP entry count exceeded");
  for (const entry of entries) {
    if (entry.name.length > 65535) throw new RangeError("ZIP part name is too long");
    size += 76 + entry.name.length * 2 + entry.bytes.length;
    if (size > maximum || size >= 0xffffffff) throw new RangeError("output byte limit exceeded");
  }
  if (size > maximum) throw new RangeError("output byte limit exceeded");
  const output = new Uint8Array(size), view = new DataView(output.buffer);
  let offset = 0;
  for (const entry of entries) {
    let crc = 0xffffffff;
    for (const byte of entry.bytes) { if (budget.step()) yield; crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!; }
    entry.crc = (crc ^ 0xffffffff) >>> 0; entry.offset = offset;
    view.setUint32(offset, 0x04034b50, true); view.setUint16(offset + 4, 20, true); view.setUint16(offset + 6, 0x800, true);
    view.setUint16(offset + 12, 33, true); view.setUint32(offset + 14, entry.crc, true);
    view.setUint32(offset + 18, entry.bytes.length, true); view.setUint32(offset + 22, entry.bytes.length, true);
    view.setUint16(offset + 26, entry.name.length, true);
    output.set(entry.name, offset + 30); output.set(entry.bytes, offset + 30 + entry.name.length);
    offset += 30 + entry.name.length + entry.bytes.length;
  }
  const directory = offset;
  for (const entry of entries) {
    if (budget.step()) yield;
    view.setUint32(offset, 0x02014b50, true); view.setUint16(offset + 4, 20, true); view.setUint16(offset + 6, 20, true);
    view.setUint16(offset + 8, 0x800, true); view.setUint16(offset + 14, 33, true); view.setUint32(offset + 16, entry.crc, true);
    view.setUint32(offset + 20, entry.bytes.length, true); view.setUint32(offset + 24, entry.bytes.length, true);
    view.setUint16(offset + 28, entry.name.length, true); view.setUint32(offset + 42, entry.offset, true);
    output.set(entry.name, offset + 46); offset += 46 + entry.name.length;
  }
  view.setUint32(offset, 0x06054b50, true); view.setUint16(offset + 8, entries.length, true); view.setUint16(offset + 10, entries.length, true);
  view.setUint32(offset + 12, offset - directory, true); view.setUint32(offset + 16, directory, true);
  return output;
}
