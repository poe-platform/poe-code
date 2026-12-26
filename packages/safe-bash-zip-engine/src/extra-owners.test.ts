import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, readZipArchive, readZipIndexedArchive, makeZipEntry, writeZipArchive, updateZipExtras } from "./zip-format.js";

const limits = settings({});
const signal = new AbortController().signal;
const modified = 1700000000000;
const accessed = 1700000100000;
const payload = Buffer.from("hello\n");

async function read(bytes: Uint8Array, mode: string) {
  const source = { size: bytes.length, read: async (offset: number, length: number) => bytes.slice(offset, offset + length) };
  if (mode !== "indexed") return (await readZipArchive(mode === "buffer" ? bytes : source, limits, signal)).entries[0]!;
  const archive = await readZipIndexedArchive(source, limits, signal, async () => {
    const chunks: Uint8Array[] = [];
    return { async append(chunk: Uint8Array) { chunks.push(new Uint8Array(chunk)); }, async finish() {
      const data = Buffer.concat(chunks);
      return { size: data.length, read: async (offset: number, length: number) => data.slice(offset, offset + length) };
    }, async close() { chunks.length = 0; } };
  });
  try { return await archive.entries.get(0); } finally { await archive.close(); }
}

const encoded = "UEsDBBQAAAAAAFxkml0gMDo2BgAAAAYAAAAKABAAcmVwb3J0LnR4dA0ADABk8VNlAPFTZfUBFABoZWxsbwpQSwECFAMUAAAAAABcZJpdIDA6NgYAAAAGAAAACgAQAAAAAAAAAAAApIEAAAAAcmVwb3J0LnR4dA0ADABk8VNlAPFTZfUBFABQSwUGAAAAAAEAAQBIAAAAPgAAAAAA";
for (const mode of ["buffer", "range", "indexed"]) test(`PKWARE Unix owner IDs survive ${mode} reads`, async () => {
  const entry = await read(Buffer.from(encoded, "base64"), mode);
  assert.equal(entry.uid, 501);
  assert.equal(entry.gid, 20);
  assert.equal(entry.modified.getTime(), modified);
  assert.equal(entry.accessed?.getTime(), accessed);
  assert.deepEqual(await collectBytes(decodeZipEntry(entry, limits, signal), { signal }), Uint8Array.from(payload));
});

function unixExtra(identifier: number, uid = 501, gid = 20): Buffer {
  const bytes = Buffer.alloc(16);
  bytes.writeUInt16LE(identifier); bytes.writeUInt16LE(12, 2);
  bytes.writeInt32LE(accessed / 1000, 4); bytes.writeInt32LE(modified / 1000, 8);
  bytes.writeUInt16LE(uid, 12); bytes.writeUInt16LE(gid, 14);
  return bytes;
}

async function archive(localExtra: Uint8Array, centralExtra = localExtra) {
  const entry = await makeZipEntry("report.txt", payload, {
    modified: new Date(modified), mode: 0o100644, directory: false, symlink: false,
  }, limits, signal, 0);
  entry.localExtra = localExtra; entry.centralExtra = centralExtra;
  return writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
}

for (const mode of ["buffer", "range", "indexed"]) {
  for (const identifier of [0x000d, 0x5855]) {
    test(`ZIP ${identifier.toString(16)} owner boundaries and rewrites survive ${mode} reads`, async () => {
      for (const [uid, gid] of [[0, 65535], [65535, 0]]) {
        const extra = Buffer.concat([unixExtra(identifier, uid, gid), Buffer.from([0xde, 0xad, 0xbe, 0xef])]);
        extra.writeUInt16LE(extra.length - 4, 2);
        const bytes = await archive(extra);
        const original = await read(bytes, mode);
        assert.equal(original.uid, uid); assert.equal(original.gid, gid);
        assert.deepEqual(await writeZipArchive({ entries: [original], comment: new Uint8Array() }, limits, signal), bytes);
        for (const updated of [original, updateZipExtras(original, original, "all", limits)]) {
          const rewritten = await read(await writeZipArchive({ entries: [updated], comment: new Uint8Array() }, limits, signal), mode);
          assert.equal(rewritten.uid, uid); assert.equal(rewritten.gid, gid);
          assert.equal(rewritten.modified.getTime(), modified);
          assert.equal(rewritten.accessed?.getTime(), accessed);
          assert.deepEqual(rewritten.localExtra?.subarray(0, extra.length), Uint8Array.from(extra));
          assert.deepEqual(rewritten.centralExtra?.subarray(0, extra.length), Uint8Array.from(extra));
          assert.deepEqual(await collectBytes(decodeZipEntry(rewritten, limits, signal), { signal }), Uint8Array.from(payload));
        }
      }
    });
  }

  test(`ZIP prefers Info-ZIP ownership over PKWARE regardless of order in ${mode} reads`, async () => {
    for (const owner of [
      Buffer.from([0x75, 0x78, 11, 0, 1, 4, 0, 0, 1, 0, 4, 0, 0, 2, 0]),
      Buffer.from([0x55, 0x78, 4, 0, 0, 0, 0xff, 0xff]),
      unixExtra(0x5855, 0, 65535),
    ]) {
      for (const extra of [Buffer.concat([unixExtra(0x000d), owner]), Buffer.concat([owner, unixExtra(0x000d)])]) {
        const entry = await read(await archive(extra), mode);
        assert.equal(entry.uid, owner[0] === 0x75 ? 65536 : 0);
        assert.equal(entry.gid, owner[0] === 0x75 ? 131072 : 65535);
      }
    }
  });

  test(`ZIP does not use central PKWARE owners during ${mode} reads`, async () => {
    const entry = await read(await archive(new Uint8Array(), unixExtra(0x000d)), mode);
    assert.equal(entry.uid, undefined); assert.equal(entry.gid, undefined);
  });

  test(`ZIP truncated PKWARE fields stay within their boundaries during ${mode} reads`, async () => {
    const neighbor = Buffer.from([0xef, 0xbe, 4, 0, 1, 2, 3, 4]);
    for (let length = 0; length < 12; length++) {
      const extra = unixExtra(0xbeef).subarray(0, 4 + length);
      extra.writeUInt16LE(length, 2);
      const bytes = await archive(Buffer.concat([extra, neighbor]), new Uint8Array());
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const offset = 30 + view.getUint16(26, true);
      view.setUint16(offset, 0x000d, true);
      if (length < 8) {
        await assert.rejects(read(bytes, mode), /truncated Unix timestamp/);
      } else {
        const entry = await read(bytes, mode);
        assert.equal(entry.uid, undefined); assert.equal(entry.gid, undefined);
        assert.equal(entry.modified.getTime(), modified);
        assert.equal(entry.accessed?.getTime(), accessed);
      }
    }
    const bytes = await archive(unixExtra(0x000d));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint16(30 + view.getUint16(26, true) + 2, 13, true);
    await assert.rejects(read(bytes, mode), /truncated extra field payload/);
  });
}
