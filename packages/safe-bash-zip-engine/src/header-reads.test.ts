import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, writeZipArchive } from "./zip-format.js";
import { ZipRanges } from "./zip/ranges.js";

const limits = settings({});
const signal = new AbortController().signal;

test("ZIP resident member fields avoid per-field numeric views", async t => {
  const entries = [];
  for (let index = 0; index < 50; index++) entries.push(await makeZipEntry(`file-${index}`, Uint8Array.of(index), {
    modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false,
  }, limits, signal, 0));
  const bytes = await writeZipArchive({ entries, comment: new Uint8Array() }, limits, signal);
  const view = t.mock.method(ZipRanges.prototype, "view");
  const archive = await readZipArchive(bytes, limits, signal);
  assert.deepEqual(archive.entries.map(entry => [entry.name, [...entry.data]]), entries.map(entry => [entry.name, [...entry.data]]));
  assert.ok(view.mock.callCount() < 100, `allocated ${view.mock.callCount()} numeric views for 50 members`);
});

for (const zip64 of [false, true]) for (const chunkSize of [512, 65536]) test(`ZIP descriptor fields preserve validation across windows, ZIP64=${zip64}, chunkSize=${chunkSize}`, async () => {
  const payload = new Uint8Array(480).fill(97);
  const entry = await makeZipEntry("file", payload, {
    modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false,
  }, limits, signal, 0);
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal, true, zip64);
  const bounded = { ...limits, chunkSize };
  const source = { size: bytes.length, async read(offset: number, length: number) {
    return bytes.slice(offset, offset + Math.min(length, 123));
  } };
  const archive = await readZipArchive(source, bounded, signal);
  assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, bounded, signal), { signal }), payload);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const descriptor = 30 + view.getUint16(26, true) + view.getUint16(28, true) + payload.length;
  bytes[descriptor + 4]! ^= 1;
  await assert.rejects(readZipArchive(source, bounded, signal), /mismatched data descriptor/);
  bytes[descriptor + 4]! ^= 1;
  bytes[14]! ^= 1;
  await assert.rejects(readZipArchive(source, bounded, signal), /size or CRC mismatch/);
});
