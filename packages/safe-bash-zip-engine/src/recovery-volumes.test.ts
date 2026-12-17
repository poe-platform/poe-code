import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ZipScope } from "./zip/safety.js";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, streamZipArchive, writeZipArchive, type ZipMetadataFactory } from "./zip-format.js";
import { repairZip } from "./zip/repair.js";
import { splitZipVolumes, openZipVolumes } from "./zip/volumes.js";

const signal = new AbortController().signal, limits = settings({});
for (const mode of ["F", "FF"] as const) for (const indexed of [false, true]) test(`${mode} repairs split coordinates, indexed=${indexed}`, async () => {
  const entries = [];
  for (const name of ["first", "second", "third"]) entries.push(await makeZipEntry(name, new Uint8Array(40000).fill(name === "first" ? 65 : 66), { modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false }, limits, signal, 0));
  const parts = await splitZipVolumes(await writeZipArchive({ entries, comment: new Uint8Array() }, limits, signal), 65536, limits, signal);
  const bytes = await collectBytes((async function* () { yield* parts; })(), { signal });
  let size = 0;
  const disks = { starts: parts.map(part => { const start = size; size += part.length; return start; }), lengths: parts.map(part => part.length) };
  let active = 0;
  const factory: ZipMetadataFactory = async () => {
    active++;
    const chunks: Uint8Array[] = [];
    return { async append(bytes) { chunks.push(bytes.slice()); }, async finish() {
      const bytes = await collectBytes((async function* () { yield* chunks; })(), { signal });
      return { size: bytes.length, async read(offset, length) { return bytes.slice(offset, offset + length); } };
    }, async close() { active--; } };
  };
  const recovered = await repairZip(bytes, mode, limits, signal, undefined, indexed ? factory : undefined, disks);
  try {
    assert.equal(recovered.partial, false);
    assert.equal(recovered.archive.entries.length, 3);
    const output = await collectBytes(streamZipArchive(recovered.archive, limits, signal, false, false, true, indexed ? factory : undefined), { signal });
    const archive = await readZipArchive(output, limits, signal);
    assert.deepEqual(archive.entries.map(entry => entry.name), ["first", "second", "third"]);
    for (const entry of archive.entries) assert.deepEqual(await collectBytes(decodeZipEntry(entry, limits, signal), { signal }), new Uint8Array(40000).fill(entry.name === "first" ? 65 : 66));
    assert.equal(new DataView(output.buffer, output.byteOffset).getUint32(0, true), 0x04034b50, "reassembled output drops the split marker");
  } finally { if ("close" in recovered.archive) await recovered.archive.close(); }
  assert.equal(active, 0);
});

for (const recovery of [false, true]) test(`volume opening preserves damaged single-file recovery=${recovery}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const scope = new ZipScope({ command: "zip", args: [], cwd: "/", env: {}, fs, signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } }, limits);
  try {
    const bytes = Uint8Array.of(0x50, 0x4b, 3, 4);
    await writeFuseFile(fs, "/broken.zip", bytes);
    if (!recovery) await assert.rejects(openZipVolumes(scope, "/broken.zip"), /missing end record/);
    else {
      const input = await openZipVolumes(scope, "/broken.zip", undefined, true);
      try { assert.deepEqual(await input.source.read(0, bytes.length), bytes); }
      finally { await input.close(); }
    }
  } finally { await scope.close(); await fs.destroy(); }
});
