import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, writeZipArchive } from "./zip-format.js";

// JSZip test/ref/text.zip at 609d95f4098a11507160cd101e0b181cfad6a582.
// See fixtures/upstream-LICENSE for the fixture's MIT license.
const textArchive = Buffer.from("UEsDBAoDAAAAAJx08Trj5ZWwDAAAAAwAAAAJAAAASGVsbG8udHh0SGVsbG8gV29ybGQKUEsBAhQDCgMAAAAAnHTxOuPllbAMAAAADAAAAAkAAAAAAAAAAAAggKSBAAAAAEhlbGxvLnR4dFBLBQYAAAAAAQABADcAAAAzAAAAAAA=", "base64");
const signal = new AbortController().signal;
const limits = settings({});

for (const ranged of [false, true]) test(`JSZip Unix extraction-version bytes decode and rewrite, ranged=${ranged}`, async () => {
  const source = ranged ? { size: textArchive.length, async read(offset: number, length: number) { return textArchive.subarray(offset, offset + length); } } : textArchive;
  const archive = await readZipArchive(source, limits, signal);
  assert.equal(archive.entries.length, 1);
  const entry = archive.entries[0]!;
  assert.equal(entry.name, "Hello.txt");
  assert.equal(new TextDecoder().decode(await collectBytes(decodeZipEntry(entry, limits, signal), { signal })), "Hello World\n");
  const rewritten = await readZipArchive(await writeZipArchive(archive, limits, signal), limits, signal);
  assert.equal(new TextDecoder().decode(await collectBytes(decodeZipEntry(rewritten.entries[0]!, limits, signal), { signal })), "Hello World\n");
});

test("host byte does not hide an unsupported extraction version", async () => {
  const invalid = new Uint8Array(textArchive);
  const view = new DataView(invalid.buffer);
  const central = view.getUint32(invalid.length - 6, true);
  view.setUint16(4, 0x03ff, true);
  view.setUint16(central + 6, 0x03ff, true);
  await assert.rejects(readZipArchive(invalid, limits, signal), /unsupported extraction version/);
});

// Reduced from JSZip test/ref/extra_filed_non_standard.zip: Android's archive
// has 51 DEFLATE members declaring version 1.0 despite using DEFLATE's 2.0 codec.
test("Android DEFLATE members with a 1.0 version label retain integrity checks", async () => {
  const payload = new TextEncoder().encode("1.1.1\n");
  const entry = await makeZipEntry("runtime.version", payload, { modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false }, limits, signal, 6, true);
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const central = view.getUint32(bytes.length - 6, true);
  view.setUint16(4, 10, true);
  view.setUint16(central + 6, 10, true);
  const archive = await readZipArchive(bytes, limits, signal);
  assert.equal(archive.entries[0]!.method, 8);
  assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, limits, signal), { signal }), payload);
  view.setUint32(14, 0, true);
  view.setUint32(central + 16, 0, true);
  const corrupt = await readZipArchive(bytes, limits, signal);
  await assert.rejects(collectBytes(decodeZipEntry(corrupt.entries[0]!, limits, signal), { signal }), /CRC32/);
});
