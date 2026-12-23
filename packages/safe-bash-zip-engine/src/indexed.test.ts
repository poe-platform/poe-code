import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, readZipIndexedArchive, writeZipArchive, type ZipMetadataSpool } from "./zip-format.js";

function backing() {
  const active = new Set<ZipMetadataSpool>();
  let peak = 0, maximum = 0;
  return {
    active,
    get peak() { return peak; },
    get maximum() { return maximum; },
    async create(): Promise<ZipMetadataSpool> {
      let bytes = new Uint8Array(), sealed = false;
      const spool: ZipMetadataSpool = {
        async append(chunk) {
          assert.equal(sealed, false);
          maximum = Math.max(maximum, chunk.length);
          const next = new Uint8Array(bytes.length + chunk.length);
          next.set(bytes); next.set(chunk, bytes.length); bytes = next;
        },
        async finish() {
          assert.equal(sealed, false); sealed = true;
          return { size: bytes.length, async read(offset, length) {
            assert.ok(active.has(spool));
            maximum = Math.max(maximum, length);
            return bytes.slice(offset, offset + length);
          } };
        },
        async close() { active.delete(spool); bytes = new Uint8Array(); },
      };
      active.add(spool); peak = Math.max(peak, active.size);
      return spool;
    },
  };
}

import extraFields from "./fixtures/unzip-extra-fields.json" with { type: "json" };
import wheelLayouts from "./fixtures/python-wheel-layouts.json" with {type:"json"};

const signal = new AbortController().signal;
const limits = settings({ limits: { chunkSize: 512 } });
async function fixture(count: number, same = false) {
  const entries = [];
  for (let i = 0; i < count; i++) entries.push(await makeZipEntry(same ? "member" : `file-${i}`, Uint8Array.of(same ? 7 : i % 251), {
    modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false,
  }, limits, signal, 0));
  const bytes = await writeZipArchive({ entries, comment: new Uint8Array() }, limits, signal);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const central = view.getUint32(bytes.length - 6, true);
  const records: Uint8Array[] = [];
  for (let offset = central; offset < bytes.length - 22;) {
    const next = offset + 46 + view.getUint16(offset + 28, true) + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    records.push(bytes.slice(offset, next)); offset = next;
  }
  let offset = central;
  for (const record of records.reverse()) { bytes.set(record, offset); offset += record.length; }
  return bytes;
}

test("indexed ZIP metadata uses bounded backing passes and lazy entries in central order", async () => {
  const bytes = await fixture(100), storage = backing();
  const archive = await readZipIndexedArchive({ size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length) }, limits, signal, storage.create);
  try {
    assert.equal(Array.isArray(archive.entries), false);
    assert.equal(archive.entries.length, 100);
    assert.equal(storage.active.size, 1);
    assert.ok(storage.peak <= 3, `active backing files ${storage.peak}`);
    assert.ok(storage.maximum <= 512, `largest metadata operation ${storage.maximum}`);
    const entry = await archive.entries.get(7);
    assert.equal(entry.name, "file-92");
    assert.equal(typeof entry.compressedOffset, "number");
    assert.deepEqual(await collectBytes(decodeZipEntry(entry, limits, signal), { signal }), Uint8Array.of(92));
    const parallel = await Promise.all([0, 99, 45, 4, 83].map(index => archive.entries.get(index)));
    assert.deepEqual(parallel.map(entry => entry.name), ["file-99", "file-0", "file-54", "file-95", "file-16"]);
    let count = 0;
    for await (const current of archive.entries) assert.equal(current.name, `file-${99 - count++}`);
    assert.equal(count, 100);
    await assert.rejects(archive.entries.get(100), /index/);
  } finally { await archive.close(); }
  assert.equal(storage.active.size, 0);
  await assert.rejects(archive.entries.get(0), /closed/);
});

test("indexed ZIP metadata closes every owned backing on validation failure", async () => {
  const bytes = await fixture(50), storage = backing();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const central = view.getUint32(bytes.length - 6, true);
  view.setUint32(central + 42, 0xffffffff, true);
  await assert.rejects(readZipIndexedArchive({ size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length) }, limits, signal, storage.create));
  assert.equal(storage.active.size, 0);
});


for(const allowUnreferencedData of [false,true])test(`indexed ZIP rejects overlapping aliases; allowUnreferencedData=${allowUnreferencedData}`, async () => {
  const bytes = await fixture(50, true), storage = backing();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const central = view.getUint32(bytes.length - 6, true);
  const second = central + 46 + view.getUint16(central + 28, true) + view.getUint16(central + 30, true) + view.getUint16(central + 32, true);
  view.setUint32(second + 42, view.getUint32(central + 42, true), true);
  await assert.rejects(readZipIndexedArchive({ size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length) }, limits, signal, storage.create,{allowUnreferencedData}), /overlapping spans/);
  assert.equal(storage.active.size, 0);
  assert.ok(storage.peak <= 3);
});

test("indexed ZIP cancellation while sorting retires every backing and preserves reason", async () => {
  const bytes = await fixture(100), storage = backing(), controller = new AbortController();
  let appends = 0;
  const create = async () => {
    const spool = await storage.create();
    return { ...spool, async append(bytes: Uint8Array) {
      await spool.append(bytes);
      if (++appends === 102) controller.abort(false);
    } };
  };
  await assert.rejects(readZipIndexedArchive({ size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length) }, limits, controller.signal, create), reason => reason === false);
  assert.equal(storage.active.size, 0);
});


for(const row of wheelLayouts.rows)for(const indexed of [false,true])test(`Python wheel layout ${row.layout}, indexed=${indexed}`,async()=>{
 const bytes=Uint8Array.from(Buffer.from(row.bytes,'hex')),storage=backing();
 const profile={allowUnreferencedData:true};
 const archive=indexed?await readZipIndexedArchive({size:bytes.length,async read(offset,length){assert.ok(length<=65536);return bytes.slice(offset,offset+length);}},limits,signal,storage.create,profile)
  :await readZipArchive(bytes,limits,signal,profile);
 try{
  const actual=[];
  for await(const entry of archive.entries)actual.push({name:entry.name,data:Buffer.from(await collectBytes(decodeZipEntry(entry,limits,signal),{signal})).toString('hex')});
  assert.deepEqual(actual,row.entries);
  assert.ok(storage.maximum<=512);assert.ok(storage.peak<=3);
 }finally{if('close' in archive)await archive.close();}
 assert.equal(storage.active.size,0);
 await assert.rejects(readZipArchive(bytes,limits,signal),/unreferenced|gaps|prefix/);
});

test('unused wheel data still counts toward archive byte admission',async()=>{
 const row=wheelLayouts.rows.find(row=>row.layout==='unreferenced-member')!;
 const bytes=Uint8Array.from(Buffer.from(row.bytes,'hex')),storage=backing();
 const bounded={...limits,maxArchiveBytes:bytes.length-1},profile={allowUnreferencedData:true};
 await assert.rejects(readZipArchive(bytes,bounded,signal,profile),/archive byte/);
 await assert.rejects(readZipIndexedArchive({size:bytes.length,async read(offset,length){return bytes.slice(offset,offset+length);}},bounded,signal,storage.create,profile),/archive byte/);
 assert.equal(storage.active.size,0);
});

// Recorded Info-ZIP inputs exercise both public readers through shared metadata parsing.
for (const row of extraFields.rows) for (const indexed of [false, true]) test(`ZIP optional extra fallback ${row.case}, indexed=${indexed}`, async () => {
  const bytes = Uint8Array.from(Buffer.from(row.bytes, "hex")), storage = backing();
  const archive = indexed
    ? await readZipIndexedArchive({ size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length) }, limits, signal, storage.create)
    : await readZipArchive(bytes, limits, signal);
  try {
    const entries = [];
    for await (const entry of archive.entries) entries.push({ name: entry.name, data: Buffer.from(await collectBytes(decodeZipEntry(entry, limits, signal), { signal })).toString() });
    assert.deepEqual(entries, [{ name: row.name, data: row.data }]);
  } finally { if ("close" in archive) await archive.close(); }
  assert.equal(storage.active.size, 0);
});

test("optional ZIP extra fallback retains metadata bounds and payload checks", async () => {
  const bytes = Buffer.from(extraFields.rows[0]!.bytes, "hex");
  const central = bytes.readUInt32LE(bytes.length - 6);
  const extra = central + 46 + bytes.readUInt16LE(central + 28);
  const truncated = Buffer.from(bytes);
  truncated.writeUInt16LE(1, extra + 6);
  await assert.rejects(readZipArchive(truncated, limits, signal), /truncated extra field payload/);
  await assert.rejects(readZipArchive(bytes, { ...limits, maxPaxBytes: 7 }, signal), /extra field/);
  const corrupt = Buffer.from(bytes);
  corrupt[30 + bytes.readUInt16LE(26) + bytes.readUInt16LE(28)]! ^= 1;
  const archive = await readZipArchive(corrupt, limits, signal);
  await assert.rejects(collectBytes(decodeZipEntry(archive.entries[0]!, limits, signal), { signal }), /CRC32 mismatch/);
});

for (const [identifier, payload] of [[1, [0, 0, 0, 0, 0, 0, 0, 0]], [0x9901, [1, 0, 65, 69, 1, 8, 0]]] as const) test(`ZIP retains duplicate structural field rejection: ${identifier}`, async () => {
  const first = Buffer.alloc(4 + payload.length), second = Buffer.alloc(4 + payload.length);
  first.writeUInt16LE(0xcafe); second.writeUInt16LE(0xbeef);
  for (const field of [first, second]) { field.writeUInt16LE(payload.length, 2); field.set(payload, 4); }
  const entry = await makeZipEntry("file", new Uint8Array(), { modified: new Date(2024, 0, 2), mode: 0o100644, directory: false, symlink: false }, limits, signal, 0);
  entry.localExtra = Buffer.concat([first, second]); entry.centralExtra = entry.localExtra;
  const bytes = Buffer.from(await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal));
  for (const field of [first, second]) {
    let offset = 0;
    while ((offset = bytes.indexOf(field, offset)) !== -1) { bytes.writeUInt16LE(identifier, offset); offset += field.length; }
  }
  await assert.rejects(readZipArchive(bytes, limits, signal), /duplicate extra field/);
});

for (const method of [0, 8]) for (const reader of ["buffered", "ranged", "indexed"]) test(`AES ${method} decodes ${reader} entries without a staging callback`, async () => {
  const body = new TextEncoder().encode("retained AES payload\n".repeat(40));
  const password = new TextEncoder().encode("secret");
  const entry = await makeZipEntry("payload", body, {
    modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false,
  }, limits, signal, method === 0 ? 0 : 6, true);
  entry.encryption = { aes: { strength: 256, version: 2 }, password, entropy: size => new Uint8Array(size).fill(17) };
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  const original = bytes.slice(), storage = backing();
  const source = { size: bytes.length, async read(offset: number, length: number) {
    assert.ok(length <= limits.chunkSize);
    return bytes.slice(offset, offset + Math.min(length, 7));
  } };
  const archive = reader === "indexed"
    ? await readZipIndexedArchive(source, limits, signal, storage.create)
    : await readZipArchive(reader === "ranged" ? source : bytes, limits, signal);
  try {
    const retained = "get" in archive.entries ? await archive.entries.get(0) : archive.entries[0]!;
    assert.equal(retained.aes?.method, method);
    if (reader !== "buffered") {
      assert.equal(retained.data.length, 0);
      assert.equal(typeof retained.compressedSource, "function");
    }
    assert.deepEqual(await collectBytes(decodeZipEntry(retained, limits, signal, password), { signal }), body);
    assert.deepEqual(bytes, original);
    const bounded = { ...limits, maxBufferedFileBytes: (retained.compressedSize ?? retained.data.length) * 2 + body.length * 2 - 1 };
    await assert.rejects(decodeZipEntry(retained, bounded, signal, password)[Symbol.asyncIterator]().next(), /authenticated staging limit/);
    await assert.rejects(decodeZipEntry(retained, limits, signal, new TextEncoder().encode("wrong"))[Symbol.asyncIterator]().next(), /incorrect password/);
    await assert.rejects(decodeZipEntry({ ...retained, size: body.length + 1 }, limits, signal, password)[Symbol.asyncIterator]().next(), /uncompressed size mismatch/);
    const corrupt = bytes.slice();
    const view = new DataView(corrupt.buffer);
    const payload = 30 + view.getUint16(26, true) + view.getUint16(28, true);
    corrupt[payload + (retained.compressedSize ?? retained.data.length) - 1]! ^= 1;
    const damaged = await readZipArchive(reader === "buffered" ? corrupt : {
      size: corrupt.length, read: async (offset, length) => corrupt.slice(offset, offset + length),
    }, limits, signal);
    await assert.rejects(decodeZipEntry(damaged.entries[0]!, limits, signal, password)[Symbol.asyncIterator]().next(), /authentication failed/);
  } finally { if ("close" in archive) await archive.close(); }
  assert.equal(storage.active.size, 0);
});

for (const prefix of [0, 7]) test(`ZIP readers retain directory coordinates with ${prefix} prefix bytes`, async () => {
  const original = await fixture(2);
  const view = new DataView(original.buffer, original.byteOffset, original.length);
  const end = original.length - 22;
  const bytes = new Uint8Array(prefix + original.length);
  bytes.set(original, prefix);
  const source = { size: bytes.length, read: async (offset: number, length: number) => bytes.slice(offset, offset + length) };
  const expected = {
    offset: end + prefix, expectedOffset: end, disk: 0, diskEntries: 2, centralDisk: 0,
    centralSize: view.getUint32(end + 12, true), centralOffset: view.getUint32(end + 16, true),
  };
  const buffered = await readZipArchive(bytes, limits, signal, { prefix: true });
  assert.deepEqual(buffered.endRecord, expected);
  const storage = backing();
  const indexed = await readZipIndexedArchive(source, limits, signal, storage.create, { prefix: true });
  try { assert.deepEqual(indexed.endRecord, expected); }
  finally { await indexed.close(); }
  assert.equal(storage.active.size, 0);
});

test("ZIP64 readers retain the wide end-record coordinates", async () => {
  const original = await readZipArchive(await fixture(2), limits, signal);
  const bytes = await writeZipArchive(original, limits, signal, false, true);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const offset = bytes.length - 98;
  const expected = {
    offset, expectedOffset: offset, disk: 0, diskEntries: 2, centralDisk: 0,
    centralSize: Number(view.getBigUint64(offset + 40, true)),
    centralOffset: Number(view.getBigUint64(offset + 48, true)),
  };
  assert.deepEqual((await readZipArchive(bytes, limits, signal)).endRecord, expected);
  const storage = backing();
  const indexed = await readZipIndexedArchive({ size: bytes.length, read: async (start, length) => bytes.slice(start, start + length) }, limits, signal, storage.create);
  try { assert.deepEqual(indexed.endRecord, expected); }
  finally { await indexed.close(); }
});
