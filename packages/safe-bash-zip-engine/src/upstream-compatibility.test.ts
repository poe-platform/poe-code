import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, readZipIndexedArchive, writeZipArchive, type ZipMetadataFactory } from "./zip-format.js";

// JSZip test/ref/text.zip at 609d95f4098a11507160cd101e0b181cfad6a582.
// See fixtures/upstream-LICENSE for the fixture's MIT license.
const textArchive = Buffer.from("UEsDBAoDAAAAAJx08Trj5ZWwDAAAAAwAAAAJAAAASGVsbG8udHh0SGVsbG8gV29ybGQKUEsBAhQDCgMAAAAAnHTxOuPllbAMAAAADAAAAAkAAAAAAAAAAAAggKSBAAAAAEhlbGxvLnR4dFBLBQYAAAAAAQABADcAAAAzAAAAAAA=", "base64");
const signal = new AbortController().signal;
const limits = settings({});

// yauzl test/success/zip64.zip at f5798e15204ffbb9a428b00217e4659684a41b0f.
// Both entries have zero local sizes, no local extra field, and 64-bit descriptors.
const wideDescriptorArchive = Buffer.from("UEsDBC0ACAAIAKd9C0kAAAAAAAAAAAAAAAAJAAAAdGVzdDEudHh0S8vPBwBQSwcIIWVzjAUAAAAAAAAAAwAAAAAAAABQSwMELQAIAAgAr30LSQAAAAAAAAAAAAAAAAkAAAB0ZXN0Mi50eHRLSiwCAFBLBwiqjP92BQAAAAAAAAADAAAAAAAAAFBLAQItAy0ACAAIAKd9C0khZXOM//////////8JABwAAAAAAAAAIACkgQAAAAB0ZXN0MS50eHQBABgAAwAAAAAAAAAFAAAAAAAAAAAAAAAAAAAAUEsBAi0DLQAIAAgAr30LSaqM/3b//////////wkAHAAAAAAAAAAgAKSBRAAAAHRlc3QyLnR4dAEAGAADAAAAAAAAAAUAAAAAAAAARAAAAAAAAABQSwYGLAAAAAAAAAAtAC0AAAAAAAAAAAACAAAAAAAAAAIAAAAAAAAApgAAAAAAAACIAAAAAAAAAFBLBgcAAAAALgEAAAAAAAABAAAAUEsFBgAAAAD///////////////8AAA==", "base64");

for (const mode of ["buffered", "ranged", "indexed"] as const) test(`yauzl central ZIP64 metadata selects wide data descriptors, ${mode}`, async () => {
  const source = { size: wideDescriptorArchive.length, async read(offset: number, length: number) { return wideDescriptorArchive.subarray(offset, offset + Math.min(length, 17)); } };
  let active = 0;
  const create: ZipMetadataFactory = async () => {
    active++;
    const chunks: Uint8Array[] = [];
    return {
      async append(chunk) { chunks.push(new Uint8Array(chunk)); },
      async finish() {
        const bytes = await collectBytes((async function* () { yield* chunks; })(), { signal });
        return { size: bytes.length, async read(offset, length) { return bytes.slice(offset, offset + length); } };
      },
      async close() { active--; chunks.length = 0; },
    };
  };
  const archive = mode === "indexed" ? await readZipIndexedArchive(source, limits, signal, create)
    : await readZipArchive(mode === "buffered" ? wideDescriptorArchive : source, limits, signal);
  try {
    const actual: [string, string][] = [];
    for await (const entry of archive.entries) actual.push([entry.name, new TextDecoder().decode(await collectBytes(decodeZipEntry(entry, limits, signal), { signal }))]);
    assert.deepEqual(actual, [["test1.txt", "foo"], ["test2.txt", "bar"]]);
  } finally { if ("close" in archive) await archive.close(); }
  assert.equal(active, 0);
});

test("wide data descriptors still validate the full 64-bit sizes", async () => {
  const bytes = new Uint8Array(wideDescriptorArchive);
  new DataView(bytes.buffer).setUint32(56, 1, true);
  await assert.rejects(readZipArchive(bytes, limits, signal), /data descriptor/);
});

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

// zip-rs tests/data/lzma.zip uses SDK 25.0 with the same LZMA1 framing.
// Reduce that producer-header difference without retaining its 2.6 MB media file.
test("LZMA SDK version identifies the producer, not the decoding properties", async () => {
  const payload = new TextEncoder().encode("LZMA interoperability ".repeat(30));
  const entry = await makeZipEntry("content", payload, { modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false }, limits, signal, 6, true, "lzma");
  entry.data[0] = 25;
  entry.data[1] = 0;
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  const archive = await readZipArchive(bytes, limits, signal);
  assert.deepEqual(await collectBytes(decodeZipEntry(archive.entries[0]!, limits, signal), { signal }), payload);
  entry.data[2] = 4;
  await assert.rejects(collectBytes(decodeZipEntry(entry, limits, signal), { signal }), /property length/);
  entry.data[2] = 5;
  entry.data[4] = 255;
  await assert.rejects(collectBytes(decodeZipEntry(entry, limits, signal), { signal }), /LZMA/);
});
