import {expect, it, vi} from "vitest";
import {createZipCodec} from "./zip.js";
import {createCompressionCodec} from "./compression.js";
import {ZipWindow} from "./zip-source.js";

const signal = new AbortController().signal;
const runtime = {compression: createCompressionCodec(), yieldTurn: async (signal: AbortSignal) => signal.throwIfAborted(), fail(message: string): never {throw new Error(message);}};
const codec = createZipCodec(runtime);
const limits = {maxArchiveBytes: 2 ** 24, maxEntryBytes: 2 ** 20, maxTotalBytes: 2 ** 24, maxMembers: 5000, maxPathBytes: 65535, maxDepth: 16, maxPaxBytes: 65535, maxTextBytes: 65535, chunkSize: 16384};
const attributes = {modified: new Date("1980-01-01T00:00:00Z"), mode: 0o100644, directory: false, symlink: false, compression: "store" as const};

async function archive(count: number): Promise<Uint8Array> {
  const entries = await Promise.all(Array.from({length: count}, (_, n) => codec.makeZipEntry(`member-${String(n).padStart(5, "0")}`, new Uint8Array([n % 256]), attributes, limits, signal)));
  return codec.writeZipArchive({entries, comment: new Uint8Array()}, limits, signal);
}

it.each([1, 10, 100, 500, 2000])("batches metadata reads for %s members with bounded source requests", async count => {
  const bytes = await archive(count);
  let reads = 0;
  const parsed = await codec.readZipArchive({size: bytes.length, async read(position, maximum) {
    reads++;
    expect(maximum).toBeLessThanOrEqual(16384);
    return bytes.subarray(position, position + maximum);
  }}, limits, signal);
  expect(reads).toBeLessThanOrEqual(4 * Math.ceil(bytes.length / 16384));
  expect(parsed.entries).toHaveLength(count);
  await Promise.all(parsed.entries.map(async (entry, n) => {
    expect(entry.name).toBe(`member-${String(n).padStart(5, "0")}`);
    expect(entry.rawName?.buffer.byteLength).toBeLessThan(256);
    const chunks = [];
    for await (const chunk of codec.decodeZipEntry(entry, limits, signal)) chunks.push(...chunk);
    expect(chunks).toEqual([n % 256]);
  }));
});

it("reuses boundary-crossing metadata with short borrowed responses and a fixed cache budget", async () => {
  const bytes = Uint8Array.from({length: 256 * 1024}, (_, n) => n % 251);
  const scratch = new Uint8Array(997);
  let reads = 0;
  const window = new ZipWindow({size: bytes.length, async read(position, maximum) {
    reads++;
    const length = Math.min(maximum, scratch.length);
    scratch.fill(0);
    scratch.set(bytes.subarray(position, position + length));
    return scratch.subarray(0, length);
  }}, 16384, signal, runtime.yieldTurn, runtime.fail);
  await window.load(16380, 16420);
  expect(window.subarray(16380, 16420)).toEqual(bytes.subarray(16380, 16420));
  const retained = window.subarray(16380, 16420);
  const before = reads;
  await window.load(16382, 16418);
  expect(reads).toBe(before);
  await window.load(32768, 32798);
  await window.load(49152, 49182);
  const fourPages = reads;
  await window.load(0, 30);
  expect(reads).toBe(fourPages);
  await window.load(65536, 65566);
  const fivePages = reads;
  await window.load(16384, 16414);
  expect(reads).toBeGreaterThan(fivePages);
  // Visit well over 64 KiB, then revisit the oldest page: it must be evicted.
  for (let position = 32768; position < bytes.length; position += 16384) {
    await window.load(position, position + 30);
    expect(window.subarray(position, position + 30)).toEqual(bytes.subarray(position, position + 30));
  }
  const after = reads;
  await window.load(0, 30);
  expect(reads).toBeGreaterThan(after);
  scratch.fill(0);
  expect(retained).toEqual(bytes.subarray(16380, 16420));
  const cached = reads;
  window.clear();
  await window.load(0, 30);
  expect(reads).toBeGreaterThan(cached);
});

it("reads records larger than the cache without retaining or corrupting page buffers", async () => {
  const name = "n".repeat(60000);
  const entry = await codec.makeZipEntry(name, new Uint8Array([7]), attributes, limits, signal);
  entry.comment = new Uint8Array(60000).fill(65);
  const bytes = await codec.writeZipArchive({entries: [entry], comment: new Uint8Array()}, limits, signal);
  const scratch = new Uint8Array(16384);
  const parsed = await codec.readZipArchive({size: bytes.length, async read(position, maximum) {
    scratch.fill(0);
    scratch.set(bytes.subarray(position, position + maximum));
    return scratch.subarray(0, maximum);
  }}, limits, signal);
  scratch.fill(0);
  expect(parsed.entries[0]!.name).toBe(name);
  expect(parsed.entries[0]!.rawName).toEqual(new TextEncoder().encode(name));
  expect(parsed.entries[0]!.localName).toEqual(new TextEncoder().encode(name));
  expect(parsed.entries[0]!.comment).toEqual(entry.comment);
});

it.each(["success", "failure", "cancellation"])("releases metadata pages on scan %s", async outcome => {
  const bytes = await archive(10);
  const clear = vi.spyOn(ZipWindow.prototype, "clear");
  const controller = new AbortController();
  const reason = new Error(outcome);
  try {
    const scan = codec.readZipArchive({size: bytes.length, async read(position, maximum) {
      if (outcome === "failure") throw reason;
      if (outcome === "cancellation") controller.abort(reason);
      return bytes.subarray(position, position + maximum);
    }}, limits, controller.signal);
    if (outcome === "success") await scan;
    else await expect(scan).rejects.toBe(reason);
    expect(clear).toHaveBeenCalledOnce();
  } finally {clear.mockRestore();}
});

it("checks cancellation even when metadata is already cached", async () => {
  const controller = new AbortController();
  const window = new ZipWindow({size: 100, async read(_position, maximum) {return new Uint8Array(maximum);}}, 16384, controller.signal, runtime.yieldTurn, runtime.fail);
  await window.load(0, 30);
  const reason = new Error("stop cached scan");
  controller.abort(reason);
  await expect(window.load(0, 30)).rejects.toBe(reason);
});

it.each(["local name", "central length", "truncated response"])("rejects %s after reading a cached archive", async kind => {
  const bytes = await archive(10);
  const header = new DataView(bytes.buffer);
  if (kind === "local name") bytes[30] = 120;
  if (kind === "central length") header.setUint16(header.getUint32(bytes.length - 6, true) + 28, 65535, true);
  await expect(codec.readZipArchive({size: bytes.length, async read(position, maximum) {
    return bytes.subarray(position, Math.min(position + maximum, bytes.length - (kind === "truncated response" ? 1 : 0)));
  }}, limits, signal)).rejects.toThrow(/filename mismatch|truncated/);
});
