import type { ByteSource } from "safe-bash-contracts";
import { fail, type ArchiveLimits } from "safe-bash-io-engine/commands/archive/internal";
import { numberField, type Header, type ReadEntry } from "./format.js";
import type { Reader } from "./stream.js";

export interface SparseData {
  size: number;
  blocks: { offset: number; size: number }[];
}

function decimal(value: string | undefined): number {
  if (!value || [...value].some(char => char < "0" || char > "9") || !Number.isSafeInteger(Number(value))) fail("invalid GNU sparse number");
  return Number(value);
}

export async function readSparse(header: Header, values: ReadonlyMap<string, string>, entry: ReadEntry, reader: Reader, limits: ArchiveLimits): Promise<void> {
  const old = header.type === "S";
  if (!old && ![...values.keys()].some(key => key.startsWith("GNU.sparse."))) return;
  if (old ? header.posix : header.type !== "0") fail("invalid GNU sparse entry type");
  const sparse: SparseData = { size: 0, blocks: [] };
  if (old) {
    sparse.size = numberField(header.bytes, 483, 12);
    const blocks = (bytes: Uint8Array, start: number, count: number) => {
      for (let index = 0; index < count; index++) {
        const offset = numberField(bytes, start + index * 24, 12);
        const size = numberField(bytes, start + index * 24 + 12, 12);
        if (offset || size) sparse.blocks.push({ offset, size });
      }
    };
    blocks(header.bytes, 386, 4);
    let extended = header.bytes[482]!;
    let metadataBytes = 0;
    while (extended) {
      if (extended !== 1) fail("invalid GNU sparse extension flag");
      metadataBytes += 512;
      if (metadataBytes > limits.maxPaxBytes) fail("GNU sparse map byte limit exceeded");
      const extension = await reader.exact(512);
      blocks(extension, 0, 21);
      extended = extension[504]!;
    }
  } else {
    sparse.size = decimal(values.get("GNU.sparse.realsize") ?? values.get("GNU.sparse.size"));
    const major = values.get("GNU.sparse.major");
    const minor = values.get("GNU.sparse.minor");
    if (major === "1" && minor === "0") {
      if (values.has("GNU.sparse.map")) fail("conflicting GNU sparse maps");
      const start = reader.position;
      const number = async () => {
        let value = "";
        while (true) {
          if (reader.position - start >= Math.min(entry.size, limits.maxPaxBytes)) fail("GNU sparse map byte limit exceeded");
          const byte = (await reader.exact(1))[0]!;
          if (byte === 10) return decimal(value);
          if (byte < 48 || byte > 57 || value.length >= 16) fail("invalid GNU sparse number");
          value += String.fromCharCode(byte);
        }
      };
      const count = await number();
      if (count > Math.min(entry.size, limits.maxPaxBytes) / 4) fail("GNU sparse map byte limit exceeded");
      for (let index = 0; index < count; index++) sparse.blocks.push({ offset: await number(), size: await number() });
      const mapSize = Math.ceil((reader.position - start) / 512) * 512;
      if (mapSize > entry.size || mapSize > limits.maxPaxBytes) fail("GNU sparse map byte limit exceeded");
      await reader.discard(mapSize - (reader.position - start));
      entry.size -= mapSize;
    } else {
      if ((major !== undefined && major !== "0") || (minor !== undefined && minor !== "0" && minor !== "1")) fail("unsupported GNU sparse version");
      const map = values.get("GNU.sparse.map");
      const numbers = map === "" ? [] : map?.split(",");
      if (!numbers || numbers.length % 2 !== 0) fail("invalid GNU sparse map");
      for (let index = 0; index < numbers.length; index += 2) sparse.blocks.push({ offset: decimal(numbers[index]), size: decimal(numbers[index + 1]) });
      if (sparse.blocks.length !== decimal(values.get("GNU.sparse.numblocks"))) fail("GNU sparse block count mismatch");
    }
    const name = values.get("GNU.sparse.name");
    if (name !== undefined) entry.name = name;
  }
  let end = 0, stored = 0;
  for (const block of sparse.blocks) {
    if (block.offset < end || block.offset > sparse.size || block.size > sparse.size - block.offset) fail("invalid GNU sparse extent");
    if (block.size > entry.size - stored) fail("GNU sparse payload size mismatch");
    end = block.offset + block.size;
    stored += block.size;
  }
  if (stored !== entry.size) fail("GNU sparse payload size mismatch");
  entry.type = "0";
  entry.sparse = sparse;
}

export async function* entryBody(reader: Reader, entry: ReadEntry, chunkSize: number): ByteSource {
  if (!entry.sparse) { yield* reader.body(entry.size); return; }
  let position = 0;
  for (const block of [...entry.sparse.blocks, { offset: entry.sparse.size, size: 0 }]) {
    while (position < block.offset) {
      reader.signal.throwIfAborted();
      const size = Math.min(chunkSize, block.offset - position);
      yield new Uint8Array(size);
      position += size;
    }
    yield* reader.body(block.size);
    position += block.size;
  }
}

/** Scan fixed tar blocks; retained revisions are checked again by createArchive. */
export async function scanSparse(context: import("safe-bash-contracts").CommandContext, source: import("./manifest-storage.js").SourceEntry, limits: ArchiveLimits): Promise<SparseData | undefined> {
  const sparse: SparseData = { size: source.entry.size, blocks: [] };
  const fh = await context.fs.open(source.ino, { signal: context.signal });
  let stored = 0;
  try {
    let offset = 0, blockOffset = 0, used = 0, data = false;
    while (offset < sparse.size) {
      const bytes = await context.fs.read(source.ino, fh, BigInt(offset), Math.min(limits.chunkSize, sparse.size - offset), { signal: context.signal });
      if (!bytes.length || bytes.length > Math.min(limits.chunkSize, sparse.size - offset)) fail("source changed during sparse scan");
      for (let index = 0; index < bytes.length;) {
        const count = Math.min(512 - used, bytes.length - index);
        data ||= bytes.subarray(index, index + count).some(byte => byte !== 0);
        used += count; index += count;
        if (used !== 512 && offset + index !== sparse.size) continue;
        if (data) {
          const previous = sparse.blocks.at(-1);
          if (previous && previous.offset + previous.size === blockOffset) previous.size += used;
          else sparse.blocks.push({ offset: blockOffset, size: used });
          stored += used;
          if (sparse.blocks.length * 40 > limits.maxPaxBytes) fail("GNU sparse map byte limit exceeded");
        }
        blockOffset += used; used = 0; data = false;
      }
      offset += bytes.length;
    }
  } finally { await context.fs.release(source.ino, fh); }
  return stored < sparse.size ? sparse : undefined;
}
