import assert from "node:assert/strict";
import test from "node:test";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { makeZipEntry, readZipArchive, updateZipExtras, writeZipArchive } from "./zip-format.js";

const limits = settings({});
const signal = new AbortController().signal;
const modified = 1700000001123;
const accessed = 1700000123456;

// APPNOTE 4.5.5: reserved DWORD, attribute tag 1, three little-endian FILETIMEs.
function ntfs(times: readonly (number | undefined)[] = [modified, accessed, modified]): Buffer {
  const bytes = Buffer.alloc(36);
  bytes.writeUInt16LE(0x000a); bytes.writeUInt16LE(32, 2);
  bytes.writeUInt16LE(1, 8); bytes.writeUInt16LE(24, 10);
  for (const [index, value] of times.entries()) {
    bytes.writeBigUInt64LE(value === undefined ? 0n : (BigInt(value) + 11644473600000n) * 10000n, 12 + index * 8);
  }
  return bytes;
}

async function archive(localExtra?: Uint8Array, centralExtra?: Uint8Array, time = modified) {
  const entry = await makeZipEntry("file", new Uint8Array([65]), {
    modified: new Date(time), mode: 0o100644, directory: false, symlink: false,
    uid: 123456, gid: 234567,
  }, limits, signal, 0);
  if (localExtra) entry.localExtra = localExtra;
  if (centralExtra) entry.centralExtra = centralExtra;
  return writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
}

for (const placement of ["local", "central", "both"] as const) {
  test(`ZIP decodes NTFS timestamps from ${placement} extras`, async () => {
    const bytes = await archive(placement === "central" ? new Uint8Array() : ntfs(), placement === "local" ? new Uint8Array() : ntfs());
    for (const source of [bytes, { size: bytes.length, read: async (offset: number, size: number) => bytes.slice(offset, offset + size) }]) {
      const entry = (await readZipArchive(source, limits, signal)).entries[0]!;
      assert.equal(entry.modified.getTime(), modified);
      assert.equal(entry.accessed?.getTime(), accessed);
      assert.equal(entry.extendedTimestamp, true);
      assert.deepEqual(await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal), bytes);
    }
  });
}

for (const identifier of [0x5855, 0x000d]) {
  test(`ZIP decodes legacy Unix timestamps from ${identifier.toString(16)} extras`, async () => {
    const extra = Buffer.alloc(16);
    extra.writeUInt16LE(identifier); extra.writeUInt16LE(12, 2);
    extra.writeInt32LE(-2, 4); extra.writeInt32LE(-1, 8);
    extra.writeUInt16LE(12, 12); extra.writeUInt16LE(34, 14);
    const bytes = await archive(extra, new Uint8Array(), -1000);
    const entry = (await readZipArchive(bytes, limits, signal)).entries[0]!;
    assert.equal(entry.modified.getTime(), -1000);
    assert.equal(entry.accessed?.getTime(), -2000);
  });
}

test("ZIP rewrites decoded ownership without losing either ID", async () => {
  const original = (await readZipArchive(await archive(), limits, signal)).entries[0]!;
  const updated = updateZipExtras(original, original, "all", limits);
  const bytes = await writeZipArchive({ entries: [updated], comment: new Uint8Array() }, limits, signal);
  const entry = (await readZipArchive(bytes, limits, signal)).entries[0]!;
  assert.equal(entry.uid, 123456); assert.equal(entry.gid, 234567);
  assert.equal(entry.modified.getTime(), original.modified.getTime());
  assert.deepEqual(entry.data, new Uint8Array([65]));
});

test("ZIP rejects truncated NTFS attributes without reading into the next extra", async () => {
  for (const length of [3, 6, 27]) {
    const extra = ntfs().subarray(0, 4 + length);
    extra.writeUInt16LE(length, 2);
    extra.writeUInt16LE(0xbeef);
    const bytes = await archive(extra, new Uint8Array());
    const field = Buffer.from(bytes).indexOf(extra);
    assert.ok(field >= 0);
    bytes[field] = 0x0a; bytes[field + 1] = 0;
    await assert.rejects(readZipArchive(bytes, limits, signal), /NTFS/);
  }
});

function ut(): Buffer {
  const bytes = Buffer.alloc(9);
  bytes.writeUInt16LE(0x5455); bytes.writeUInt16LE(5, 2); bytes[4] = 1;
  bytes.writeInt32LE(Math.floor(modified / 1000), 5);
  return bytes;
}

test("ZIP prefers explicit UT timestamps independently of field order and keeps NTFS access time", async () => {
  for (const extra of [Buffer.concat([ut(), ntfs()]), Buffer.concat([ntfs(), ut()])]) {
    const entry = (await readZipArchive(await archive(extra, extra), limits, signal)).entries[0]!;
    assert.equal(entry.modified.getTime(), Math.floor(modified / 1000) * 1000);
    assert.equal(entry.accessed?.getTime(), accessed);
  }
  const mixed = await archive(ntfs(), ut());
  const entry = (await readZipArchive(mixed, limits, signal)).entries[0]!;
  assert.equal(entry.modified.getTime(), Math.floor(modified / 1000) * 1000);
  assert.deepEqual(await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal), mixed);
});

test("ZIP preserves unknown NTFS attributes and rejects conflicting millisecond timestamps", async () => {
  const extra = Buffer.concat([ntfs(), Buffer.from([2, 0, 1, 0, 42])]);
  extra.writeUInt16LE(extra.length - 4, 2);
  const bytes = await archive(extra, extra);
  const entry = (await readZipArchive(bytes, limits, signal)).entries[0]!;
  assert.deepEqual(entry.localExtra, Uint8Array.from(extra));
  await assert.rejects(writeZipArchive({ entries: [{ ...entry, modified: new Date(modified + 1) }], comment: new Uint8Array() }, limits, signal), /timestamp metadata mismatch/);
  const changed = Uint8Array.from(bytes);
  const field = Buffer.from(bytes).indexOf(extra);
  changed[field + 12] = changed[field + 12]! ^ 0x80;
  changed[field + 13] = changed[field + 13]! ^ 0x80;
  await assert.rejects(readZipArchive(changed, limits, signal), /timestamp mismatch/);
});

test("ZIP updates NTFS-backed entries using fresh explicit timestamps", async () => {
  const original = (await readZipArchive(await archive(ntfs(), ntfs()), limits, signal)).entries[0]!;
  const updated = updateZipExtras({ ...original, modified: new Date(1800000000000), accessed: new Date(1800000001000) }, original, "all", limits);
  const entry = (await readZipArchive(await writeZipArchive({ entries: [updated], comment: new Uint8Array() }, limits, signal), limits, signal)).entries[0]!;
  assert.equal(entry.modified.getTime(), 1800000000000);
  assert.equal(entry.accessed?.getTime(), 1800000001000);
});

for (const times of [[0, 0], [undefined, accessed], [modified, undefined]] as const) {
  test(`ZIP treats NTFS slots independently: ${times.join(", ")}`, async () => {
    const time = times[0] ?? new Date(2026, 11, 26, 12, 34, 56).getTime();
    const extra = ntfs(times);
    const bytes = await archive(extra, extra, time);
    const entry = (await readZipArchive(bytes, limits, signal)).entries[0]!;
    assert.equal(entry.modified.getTime(), time);
    assert.equal(entry.accessed?.getTime(), times[1]);
    assert.equal(entry.extendedTimestamp, times[0] !== undefined);
    assert.deepEqual(await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal), bytes);
  });
}

test("ZIP falls back from absent NTFS slots to legacy Unix fields independently of order", async () => {
  const legacy = Buffer.alloc(12);
  legacy.writeUInt16LE(0x5855); legacy.writeUInt16LE(8, 2);
  legacy.writeInt32LE(1700000100, 4); legacy.writeInt32LE(1700000001, 8);
  for (const times of [[undefined, undefined], [undefined, accessed], [modified, undefined]] as const) {
    for (const extra of [Buffer.concat([ntfs(times), legacy]), Buffer.concat([legacy, ntfs(times)])]) {
      const time = times[0] ?? 1700000001000;
      const bytes = await archive(extra, extra, time);
      const entry = (await readZipArchive(bytes, limits, signal)).entries[0]!;
      assert.equal(entry.modified.getTime(), time);
      assert.equal(entry.accessed?.getTime(), times[1] ?? 1700000100000);
      assert.deepEqual(await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal), bytes);
    }
  }
  // Access-only NTFS metadata must not change the legacy mtime's second precision.
  const central = Buffer.concat([ntfs([undefined, accessed]), legacy]);
  const bytes = await archive(ntfs(), central, 1700000001000);
  const entry = (await readZipArchive(bytes, limits, signal)).entries[0]!;
  assert.equal(entry.modified.getTime(), 1700000001000);
  assert.deepEqual(await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal), bytes);
});

test("ZIP preserves unknown NTFS attributes alongside zero slots and explicit UT fallback", async () => {
  const extra = Buffer.concat([ntfs([]), Buffer.from([2, 0, 1, 0, 42])]);
  extra.writeUInt16LE(extra.length - 4, 2);
  for (const fields of [extra, Buffer.concat([extra, ut()]), Buffer.concat([ut(), extra])]) {
    const time = fields === extra ? new Date(2026, 11, 26, 12, 34, 56).getTime() : Math.floor(modified / 1000) * 1000;
    const bytes = await archive(fields, fields, time);
    const entry = (await readZipArchive(bytes, limits, signal, { retain: true })).entries[0]!;
    assert.equal(entry.modified.getTime(), time);
    assert.equal(entry.accessed, undefined);
    assert.deepEqual(entry.localExtra, Uint8Array.from(fields));
    assert.deepEqual(entry.centralExtra, Uint8Array.from(fields));
    assert.deepEqual(await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal), bytes);
  }
});
