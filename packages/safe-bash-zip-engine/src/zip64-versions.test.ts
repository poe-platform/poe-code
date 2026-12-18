import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes, type ByteSource } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, readZipIndexedArchive, writeZipArchive, type ZipMetadataFactory } from "./zip-format.js";

const signal = new AbortController().signal;
const limits = settings({});
const payload = new TextEncoder().encode("ZIP64 member\n");
const password = new TextEncoder().encode("secret");

// Exercise the caller-owned authenticated staging used by unzip.
async function* stage(source: ByteSource): ByteSource {
  yield await collectBytes(source, { signal });
}

async function fixture(version: number) {
  const entry = await makeZipEntry("member.txt", payload, {
    modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false,
  }, limits, signal, version === 63 ? 6 : 0, true, version === 63 ? "lzma" : "deflate");
  if (version === 51) entry.encryption = { password, entropy: async size => new Uint8Array(size).fill(7), aes: { version: 2, strength: 256 } };
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal, false, true);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // APPNOTE 4.3.14 / 4.4.3: ZIP64 starts at 4.5, AES needs 5.1,
  // and LZMA needs 6.3. The directory version must not exclude those codecs.
  const end = bytes.length - 22;
  const zip64 = Number(view.getBigUint64(end - 12, true));
  view.setUint16(zip64 + 14, version, true);
  return bytes;
}

for (const version of [45, 46, 51, 63]) test(`ZIP64 extraction version ${version} reaches member decoding in every reader`, async () => {
  const bytes = await fixture(version);
  const source = { size: bytes.length, async read(offset: number, length: number) { return bytes.slice(offset, offset + Math.min(length, 17)); } };
  let active = 0;
  const create: ZipMetadataFactory = async () => {
    active++;
    const chunks: Uint8Array[] = [];
    return {
      async append(chunk) { chunks.push(chunk.slice()); },
      async finish() {
        const data = await collectBytes((async function* () { yield* chunks; })(), { signal });
        return { size: data.length, async read(offset, length) { return data.slice(offset, offset + length); } };
      },
      async close() { active--; },
    };
  };
  for (const mode of ["buffered", "ranged", "indexed"]) {
    const archive = mode === "indexed" ? await readZipIndexedArchive(source, limits, signal, create)
      : await readZipArchive(mode === "buffered" ? bytes : source, limits, signal);
    try {
      assert.equal(archive.entries.length, 1);
      for await (const entry of archive.entries) {
        assert.equal(entry.name, "member.txt");
        assert.equal(entry.method, version === 51 ? 99 : version === 63 ? 14 : 0);
        assert.deepEqual(await collectBytes(decodeZipEntry(entry, limits, signal, password, stage), { signal }), payload);
        if (version === 51) await assert.rejects(collectBytes(decodeZipEntry(entry, limits, signal, new TextEncoder().encode("wrong"), stage), { signal }), /password|authentication/);
      }
    } finally { if ("close" in archive) await archive.close(); }
    assert.equal(active, 0);
  }
  await assert.rejects(readZipArchive(source, { ...limits, maxMembers: 0 }, signal), /member limit/);
  await assert.rejects(readZipArchive(bytes, { ...limits, maxEntryBytes: payload.length - 1 }, signal), /byte/);
});

for (const version of [44, 47, 50, 52, 62, 64, 65535]) test(`ZIP64 still rejects unsupported extraction version ${version}`, async () => {
  const bytes = await fixture(version);
  const source = { size: bytes.length, async read(offset: number, length: number) { return bytes.slice(offset, offset + length); } };
  for (const input of [bytes, source]) await assert.rejects(readZipArchive(input, limits, signal), /unsupported end-record extraction version/);
});
