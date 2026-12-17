import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, readZipIndexedArchive, streamZipArchive, writeZipArchive, type ZipMetadataFactory } from "./zip-format.js";

const signal = new AbortController().signal;
const limits = settings({});
// APPNOTE 4.4: retained payloads need no decoder. Strong encryption uses bit 6,
// version 5.0+, and extra field 0x0017; internal attribute bit 1 denotes records.
const cases = [
  { name: "opaque method", method: 98, flags: 0, version: 63, attributes: 0 },
  { name: "strong encryption", method: 0, flags: 65, version: 50, attributes: 0 },
  { name: "extraction version", method: 0, flags: 0, version: 63, attributes: 0 },
  { name: "special-file attributes", method: 0, flags: 0, version: 10, attributes: 0 },
  { name: "record attributes", method: 0, flags: 0, version: 10, attributes: 2 },
];

async function fixture(row: typeof cases[number]) {
  const entry = await makeZipEntry("keep", new Uint8Array(32).fill(7), { modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false }, limits, signal, 0);
  // Reserve a well-framed extra field, then mark it as strong encryption.
  if (row.flags & 64) entry.localExtra = entry.centralExtra = Uint8Array.of(0xfe, 0xca, 8, 0, 2, 0, 0x10, 0x66, 0x80, 0, 1, 0);
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const central = view.getUint32(bytes.length - 6, true);
  for (const [offset, version, flags, method] of [[0, 4, 6, 8], [central, 6, 8, 10]]) {
    view.setUint16(offset! + version!, row.version, true);
    view.setUint16(offset! + flags!, row.flags, true);
    view.setUint16(offset! + method!, row.method, true);
  }
  view.setUint16(central + 36, row.attributes, true);
  if (row.name === "special-file attributes") view.setUint32(central + 38, 0o020644 * 65536, true);
  if (row.flags & 64) {
    view.setUint16(34, 0x0017, true);
    view.setUint16(central + 50, 0x0017, true);
  }
  return bytes;
}

for (const row of cases) for (const indexed of [false, true]) test(`retains ${row.name}, indexed=${indexed}`, async () => {
  const bytes = await fixture(row);
  let open = 0;
  const factory: ZipMetadataFactory = async () => {
    open++;
    const chunks: Uint8Array[] = [];
    return {
      async append(bytes) { chunks.push(bytes.slice()); },
      async finish() {
        const data = await collectBytes((async function* () { yield* chunks; })(), { signal });
        return { size: data.length, async read(offset, length) { return data.slice(offset, offset + length); } };
      },
      async close() { open--; },
    };
  };
  const profile = { retain: true };
  const archive = indexed
    ? await readZipIndexedArchive({ size: bytes.length, async read(offset, length) { return bytes.slice(offset, offset + length); } }, limits, signal, factory, profile)
    : await readZipArchive(bytes, limits, signal, profile);
  try {
    const entries = [];
    for await (const entry of archive.entries) entries.push(entry);
    const entry = entries[0]!;
    assert.equal(entry.method, row.method);
    if (row.attributes === 0) await assert.rejects(collectBytes(decodeZipEntry(entry, limits, signal), { signal }), /unsupported/);
    const output = await collectBytes(streamZipArchive(archive, limits, signal, false, false, true, indexed ? factory : undefined), { signal });
    assert.deepEqual(output, bytes, "retained member metadata and payload must survive unchanged");
    await assert.rejects(readZipArchive(bytes, { ...limits, maxEntryBytes: 1 }, signal, profile), /byte/);
    const corrupt = bytes.slice();
    new DataView(corrupt.buffer).setUint32(18, 0xffffffff, true);
    await assert.rejects(readZipArchive(corrupt, limits, signal, profile), /ZIP64|mismatch/);
  } finally { if ("close" in archive) await archive.close(); }
  assert.equal(open, 0);
});

for (const boundary of ["path", "masked headers", "total", "members", "cancel"] as const) test(`retained readers preserve ${boundary} boundary`, async () => {
  const bytes = await fixture(cases[0]!);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const central = view.getUint32(bytes.length - 6, true);
  const restricted = { ...limits };
  const controller = new AbortController();
  if (boundary === "path") {
    bytes.set(new TextEncoder().encode("../x"), 30);
    bytes.set(new TextEncoder().encode("../x"), central + 46);
  } else if (boundary === "masked headers") {
    view.setUint16(6, 0x2000, true);
    view.setUint16(central + 8, 0x2000, true);
  } else if (boundary === "total") restricted.maxTotalBytes = 1;
  else if (boundary === "members") restricted.maxMembers = 0;
  else controller.abort(new Error("cancel retained read"));
  await assert.rejects(readZipArchive(bytes, restricted, controller.signal, { retain: true }), /unsafe|masked|limit|cancel/);
});
