import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import edgeRecords from "./fixtures/legacy/edge-records.json" with { type: "json" };
import { aesExtra } from "./zip/aes.js";
import { decodeZipEntry, makeZipEntry, readZipArchive, writeZipArchive } from "./zip-format.js";

const signal = new AbortController().signal;
const limits = settings({});
const attributes = { modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false };
const password = new TextEncoder().encode("secret");

// WinZip AES 1.04 preserves the underlying compression method and its flags.
for (const method of ["deflate", "bzip2", "lzma"] as const) for (const streamed of [false, true]) {
  test(`AES ${method}, streamed=${streamed}, authenticates before returning plaintext`, async () => {
    const body = new TextEncoder().encode("hello archive\n".repeat(8));
    const entry = await makeZipEntry("file", streamed ? new Uint8Array() : body, attributes, limits, signal, 6, true, method);
    if (streamed) { entry.data = new Uint8Array(); entry.source = toByteSource(body); }
    entry.encryption = { aes: { strength: 128, version: 2 }, password, entropy: size => new Uint8Array(size) };
    const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
    const archive = await readZipArchive(bytes, limits, signal);
    const member = archive.entries[0]!;
    assert.equal(member.aes?.method, method === "lzma" ? 14 : method === "bzip2" ? 12 : 8);
    if (method === "lzma") assert.equal(member.flags! & 2, 2, "LZMA end marker flag survives encryption");
    assert.deepEqual(await collectBytes(decodeZipEntry(member, limits, signal, password), { signal }), body);
    member.data[member.data.length - 1]! ^= 1;
    const output: Uint8Array[] = [];
    await assert.rejects(async () => {
      for await (const chunk of decodeZipEntry(member, limits, signal, password)) output.push(chunk);
    }, /authentication/);
    assert.deepEqual(output, []);
  });
}

for (const method of [20, 93, 98]) test(`retains opaque AES method ${method} without decrypting`, async () => {
  const entry = await makeZipEntry("opaque", new Uint8Array(32), attributes, limits, signal, 0);
  entry.method = 99;
  entry.flags = 0x801;
  entry.versionNeeded = 63;
  entry.aes = { strength: 128, version: 2, method };
  entry.crc32 = 0;
  entry.localExtra = entry.centralExtra = aesExtra(entry.aes, method);
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  const archive = await readZipArchive(bytes, limits, signal, { retain: true });
  assert.equal(archive.entries[0]!.aes?.method, method);
  assert.deepEqual(await writeZipArchive(archive, limits, signal), bytes);
  await assert.rejects(collectBytes(decodeZipEntry(archive.entries[0]!, limits, signal, password), { signal }), /unsupported/);
});

for (const method of [1, 6, 9]) test(`AES preserves legacy method ${method} and compression flags`, async () => {
  const row = edgeRecords.find(row => row.method === method && row.size < 100)!;
  const entry = { ...attributes, name: "legacy", data: Buffer.from(row.data, "hex"), method, flags: row.flags,
    size: row.size, crc32: row.crc,
    encryption: { aes: { strength: 128 as const, version: 1 as const }, password, entropy: (size: number) => new Uint8Array(size) } };
  await assert.rejects(writeZipArchive({ entries: [{ ...entry, data: new Uint8Array(), source: toByteSource("plaintext") }], comment: new Uint8Array() }, limits, signal), /retained payloads/);
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  const member = (await readZipArchive(bytes, limits, signal)).entries[0]!;
  assert.equal(member.flags! & 6, row.flags & 6);
  const decoded = await collectBytes(decodeZipEntry(member, limits, signal, password), { signal });
  assert.equal(Buffer.from(decoded).toString(), row.text.repeat(Math.ceil(row.size / row.text.length)).slice(0, row.size));
});
