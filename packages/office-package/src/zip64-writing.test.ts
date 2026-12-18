import { expect, it } from "vitest";
import { createZipCodec, type ZipEntry } from "./zip.js";
import { createCompressionCodec } from "./compression.js";

const limits = {
  maxArchiveBytes: 16 * 1024 * 1024, maxEntryBytes: 0x100000000,
  maxTotalBytes: 0x100000000, maxMembers: 65536, maxPathBytes: 256,
  maxDepth: 16, maxPaxBytes: 1024, maxTextBytes: 1024, chunkSize: 16384
};
const signal = new AbortController().signal;
const runtime = {
  async yieldTurn(signal: AbortSignal) { signal.throwIfAborted(); },
  fail(message: string): never { throw new Error(message); },
  compression: createCompressionCodec()
};
const empty: ZipEntry = {
  name: "x", data: new Uint8Array(), size: 0, method: 0, crc32: 0,
  modified: new Date("1980-01-01T00:00:00Z"), mode: 0o100644, directory: false, symlink: false
};

it.each([65534, 65535, 65536])("serializes %s members with exact directory counts", async count => {
  const zip = createZipCodec(runtime, { zip64: true });
  const entries = Array.from({ length: count }, (_, index) => ({ ...empty, name: `p${index}` }));
  const bytes = await zip.writeZipArchive({ entries, comment: Uint8Array.of(65) }, limits, signal);
  const view = new DataView(bytes.buffer), end = bytes.length - 23;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  expect(view.getUint16(end + 10, true)).toBe(Math.min(count, 65535));
  if (count >= 65535) {
    expect(view.getUint32(end - 20, true)).toBe(0x07064b50);
    const extended = Number(view.getBigUint64(end - 12, true));
    expect(view.getUint32(extended, true)).toBe(0x06064b50);
    expect(view.getBigUint64(extended + 32, true)).toBe(BigInt(count));
  }
  const parsed = await zip.readZipArchive(bytes, limits, signal);
  expect(parsed.entries).toHaveLength(count);
  expect(parsed.entries.at(-1)?.name).toBe(`p${count - 1}`);
  expect(parsed.comment).toEqual(Uint8Array.of(65));
  await expect(zip.writeZipArchive({ entries, comment: new Uint8Array() }, { ...limits, maxMembers: count - 1 }, signal)).rejects.toThrow("member");
});

it.each([0xfffffffe, 0xffffffff, 0x100000000])("retains %s decoded-size metadata without allocating its expansion", async size => {
  const zip = createZipCodec(runtime, { zip64: true });
  // A metadata-only codec does not decompress payloads; the declared size is deliberately synthetic.
  const entry = { ...empty, size, method: 8, data: Uint8Array.of(3, 0) };
  const bytes = await zip.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  const view = new DataView(bytes.buffer);
  expect(view.getUint32(22, true)).toBe(Math.min(size, 0xffffffff));
  expect(view.getUint16(4, true)).toBe(size >= 0xffffffff ? 45 : 20);
  const parsed = await zip.readZipArchive(bytes, limits, signal);
  expect(parsed.entries[0]?.size).toBe(size);
  expect(parsed.entries[0]?.data).toEqual(entry.data);
  await expect(zip.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, { ...limits, maxEntryBytes: size - 1 }, signal)).rejects.toThrow("entry byte");
});

it("stages member-count overflow through both add paths and budgets the ZIP64 footer", async () => {
  const zip = createZipCodec(runtime, { zip64: true });
  const memory = new Uint8Array(16 * 1024 * 1024); let next = 8;
  const storage = {
    allocate(length: number) { const start = next; next += length; return start; },
    async read(position: number, length: number) { return memory.slice(position, position + length); },
    async write(position: number, bytes: Uint8Array) { memory.set(bytes, position); }
  };
  const writer = zip.createStagedWriter(storage, limits, signal);
  for (let index = 0; index < 65536; index++) {
    if (index === 65535) await writer.addSource(`p${index}`, (async function* () {})(), { ...empty, compression: "store" });
    else await writer.add({ ...empty, name: `p${index}` });
  }
  const sealed = writer.seal();
  const chunks = []; for await (const chunk of sealed.read()) chunks.push(chunk);
  const bytes = new Uint8Array(Buffer.concat(chunks));
  expect(bytes.length).toBe(sealed.size);
  const view = new DataView(bytes.buffer), end = bytes.length - 22;
  expect(view.getBigUint64(end - 76 + 32, true)).toBe(65536n);
  expect((await zip.readZipArchive(bytes, limits, signal)).entries).toHaveLength(65536);
  const entries = Array.from({ length: 65536 }, (_, index) => ({ ...empty, name: `p${index}` }));
  await expect(zip.writeZipArchive({ entries, comment: new Uint8Array() }, { ...limits, maxArchiveBytes: bytes.length - 1 }, signal)).rejects.toThrow("archive byte");
  const bounded = zip.createStagedWriter(storage, { ...limits, maxMembers: 1 }, signal);
  await bounded.add(empty);
  await expect(bounded.addSource("second", (async function* () {})(), empty)).rejects.toThrow("member");
});

it("keeps the classic profile bounded and accounts for generated extra fields", async () => {
  const classic = createZipCodec(runtime);
  await expect(classic.writeZipArchive({ entries: Array(65535).fill(empty), comment: new Uint8Array() }, limits, signal)).rejects.toThrow("member");
  const entry = { ...empty, size: 0x100000000, method: 8, data: Uint8Array.of(3, 0) };
  await expect(classic.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal)).rejects.toThrow("entry byte");
  const zip = createZipCodec(runtime, { zip64: true });
  await expect(zip.writeZipArchive({ entries: [entry], comment: new Uint8Array() }, { ...limits, maxPaxBytes: 28 }, signal)).rejects.toThrow("extra field");
});

it("writes wide streamed sizes and subsequent offsets using bounded sparse storage", async () => {
  const zip = createZipCodec(runtime, { zip64: true });
  const size = 0x100000000, wideLimits = { ...limits, maxArchiveBytes: size + 4096 };
  const records = new Map<number, Uint8Array>(); let next = 8;
  const storage = {
    allocate(length: number) { const start = next; next += length; return start; },
    async read(position: number, length: number) { return records.get(position)?.slice(0, length) ?? new Uint8Array(length); },
    async write(position: number, bytes: Uint8Array) {
      // Payload chunks are all zero; retain only chain links and ZIP headers.
      if (bytes.length < 16384) records.set(position, new Uint8Array(bytes));
    }
  };
  const writer = zip.createStagedWriter(storage, wideLimits, signal);
  const zeros = new Uint8Array(1024 * 1024);
  await writer.add({ ...empty, size, compressedSize: size, data: (async function* () {
    for (let offset = 0; offset < size; offset += zeros.length) yield zeros;
  })() });
  await writer.add({ ...empty, name: "after" });
  const sealed = writer.seal();
  const headers = [...records.values()].filter(bytes => bytes.length > 30);
  const local = headers.find(bytes => new DataView(bytes.buffer).getUint32(0, true) === 0x04034b50)!;
  const first = new DataView(local.buffer);
  expect(first.getUint32(18, true)).toBe(0xffffffff);
  expect(first.getUint32(22, true)).toBe(0xffffffff);
  expect(first.getBigUint64(44, true)).toBe(BigInt(size));
  expect(first.getBigUint64(52, true)).toBe(BigInt(size));
  const central = headers.filter(bytes => new DataView(bytes.buffer).getUint32(0, true) === 0x02014b50);
  const second = new DataView(central[1]!.buffer);
  expect(second.getUint32(42, true)).toBe(0xffffffff);
  expect(second.getBigUint64(64, true)).toBe(BigInt(size + local.length));
  expect(sealed.size).toBe(size + local.length + 44 + central[0]!.length + central[1]!.length + 98);
});
