import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { collectBytes } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, readZipArchive, writeZipArchive } from "./zip-format.js";
import expected from "./fixtures/legacy/expected.json" with { type: "json" };

// Apache Commons Compress src/test/resources (Apache-2.0, fixtures/legacy/LICENSE).
// SHA-256 records of concatenated `unzip -p` output, Info-ZIP UnZip 6.00.
const signal = new AbortController().signal;
const limits = settings({});
for (const row of expected) for (const ranged of [false, true]) {
  test(`legacy ZIP ${row.archive}, ranged=${ranged}`, async () => {
    const bytes = new Uint8Array(await readFile(new URL(`./fixtures/legacy/${row.archive}`, import.meta.url)));
    const source = ranged ? { size: bytes.length, async read(offset: number, length: number) { return bytes.slice(offset, offset + Math.min(length, 13)); } } : bytes;
    const archive = await readZipArchive(source, limits, signal);
    const hash = createHash("sha256");
    for (const entry of archive.entries) {
      hash.update(await collectBytes(decodeZipEntry(entry, limits, signal), { signal }));
    }
    assert.equal(hash.digest("hex"), row.sha256);
    // Updating unrelated members must preserve legacy compressed payloads.
    const rewritten = await readZipArchive(await writeZipArchive(archive, limits, signal), limits, signal);
    assert.deepEqual(rewritten.entries.map(entry => [entry.method, entry.flags]), archive.entries.map(entry => [entry.method, entry.flags]));
    for (const entry of rewritten.entries) {
      await collectBytes(decodeZipEntry(entry, limits, signal), { signal });
      await assert.rejects(collectBytes(decodeZipEntry({ ...entry, crc32: entry.crc32 ^ 1 }, limits, signal), { signal }), /CRC32/);
      await assert.rejects(collectBytes(decodeZipEntry({ ...entry, size: entry.size - 1 }, limits, signal), { signal }), /size|byte|length/);
    }
  });
}

import edgeRecords from "./fixtures/legacy/edge-records.json" with { type: "json" };
import type { ZipEntry } from "./zip-format.js";

// Hand-built APPNOTE streams checked once with Info-ZIP UnZip 6.00.
for (const row of edgeRecords) test(row.name, async () => {
  const entry: ZipEntry = { name: "test", data: Buffer.from(row.data, "hex"), method: row.method, flags: row.flags,
    size: row.size, crc32: row.crc, modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false };
  const expected = Buffer.from(row.text.repeat(Math.ceil(row.size / row.text.length)).slice(0, row.size));
  await assert.rejects(writeZipArchive({ entries: [{ ...entry, data: new Uint8Array(), source: (async function* () { yield expected; })() }], comment: new Uint8Array() }, limits, signal), /retained payload/);
  const decoded = await collectBytes(decodeZipEntry(entry, limits, signal), { signal });
  assert.deepEqual(Buffer.from(decoded), expected);
  await assert.rejects(collectBytes(decodeZipEntry({ ...entry, data: entry.data.subarray(0, -1) }, limits, signal), { signal }), /truncated/);
  await assert.rejects(collectBytes(decodeZipEntry({ ...entry, data: Buffer.concat([entry.data, Buffer.of(0)]) }, limits, signal), { signal }), /trailing/);
  await assert.rejects(collectBytes(decodeZipEntry(entry, { ...limits, maxPatternSteps: 1 }, signal), { signal }), /work limit/);
  await assert.rejects(collectBytes(decodeZipEntry(entry, { ...limits, maxEntryBytes: entry.size - 1 }, signal), { signal }), /byte limit/);
});

test("legacy decoder closes its source on mid-stream cancellation", async () => {
  const row = edgeRecords.find(row => row.method === 9 && row.size > 65536)!;
  const abort = new AbortController(), reason = new Error("cancel decoding");
  let closed = false;
  const entry: ZipEntry = { name: "test", data: new Uint8Array(), method: 9, flags: 0, size: row.size, crc32: row.crc,
    modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false,
    compressedSource: async function* () { try { yield Buffer.from(row.data, "hex"); } finally { closed = true; } } };
  const decoded = decodeZipEntry(entry, { ...limits, chunkSize: 512 }, abort.signal)[Symbol.asyncIterator]();
  assert.equal((await decoded.next()).value?.length, 512);
  abort.abort(reason);
  await assert.rejects(decoded.next(), error => error === reason);
  assert.equal(closed, true);
});

for (const [method, data, message] of [
  [1, "2c01", "dictionary code"], // Undefined first code 300.
  [1, "000700", "control code"], // Escape 256 followed by invalid control 3.
  [6, "00f0", "incomplete implode tree"],
  [6, "03f0f0f0f0", "oversubscribed"],
  [9, "07", "block"],
  [9, "0101000000", "stored length"],
  [9, "0302", "distance"], // Match before any literals.
] as const) test(`malformed method ${method}: ${message}`, async () => {
  const entry: ZipEntry = { name: "test", data: Buffer.from(data, "hex"), method, flags: 0, size: 1, crc32: 0,
    modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false };
  await assert.rejects(collectBytes(decodeZipEntry(entry, limits, signal), { signal }), error => error instanceof Error && error.message.includes(message));
});
