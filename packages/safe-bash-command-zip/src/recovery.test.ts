import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { settings, type ArchiveCommandsOptions } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, writeZipArchive } from "safe-bash-zip-engine/zip-format";
import { splitZipVolumes, volumeName } from "safe-bash-zip-engine/zip/volumes";
import { createZipCommand } from "./index.js";

const signal = new AbortController().signal, limits = settings({});
const password = new TextEncoder().encode("secret");
async function fixture(encrypted = false) {
  const entries = [];
  for (const name of ["first", "second", "third"]) {
    const entry = await makeZipEntry(name, new Uint8Array(40000).fill(name === "first" ? 65 : 66), { modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false }, limits, signal, 0);
    if (encrypted) entry.encryption = { password, entropy: async size => new Uint8Array(size).fill(7) };
    entries.push(entry);
  }
  return writeZipArchive({ entries, comment: new Uint8Array() }, limits, signal);
}
async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], options: ArchiveCommandsOptions = {}) {
  let stdout = "", stderr = "";
  const result = await createZipCommand(options).execute({ command: "zip", args, cwd: "/", env: {}, fs, signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}
async function check(fs: ReturnType<typeof createMemoryFuseFileSystem>, encrypted = false) {
  const archive = await readZipArchive(await readFuseFile(fs, "/fixed.zip"), limits, signal);
  assert.deepEqual(archive.entries.map(entry => entry.name), ["first", "second", "third"]);
  for (const entry of archive.entries) {
    assert.equal(Boolean((entry.flags ?? 0) & 1), encrypted);
    assert.deepEqual(await collectBytes(decodeZipEntry(entry, limits, signal, encrypted ? password : undefined), { signal }), new Uint8Array(40000).fill(entry.name === "first" ? 65 : 66));
  }
}

for (const mode of ["F", "FF"]) test(`-${mode} reassembles host-resolved split input into one archive`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const parts = await splitZipVolumes(await fixture(), 65536, limits, signal);
    for (const [disk, bytes] of parts.entries()) await writeFuseFile(fs, volumeName("/input.zip", disk, parts.length), bytes);
    const requested: number[] = [];
    const result = await run(fs, [`-${mode}`, "input.zip", "--out", "fixed.zip"], { zipHost: { volume: ({ archive, disk, disks }) => { requested.push(disk); return volumeName(archive, disk, disks); } } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /verified recovered members/);
    assert.equal(result.stderr, "");
    assert.deepEqual(requested, parts.slice(0, -1).map((_, index) => index));
    await check(fs);
    for (const [disk, bytes] of parts.entries()) assert.deepEqual(await readFuseFile(fs, volumeName("/input.zip", disk, parts.length)), bytes);
    assert.equal((await readFuseDirectory(fs, "/")).length, parts.length + 1);
  } finally { await fs.destroy(); }
});

for (const mode of ["F", "FF", "A"]) for (const supplied of ["secret", "wrong"]) test(`-${mode} verifies encrypted input with -P ${supplied}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = await fixture(true);
    await writeFuseFile(fs, "/input.zip", bytes);
    const result = await run(fs, [`-${mode}`, "-P", supplied, "input.zip", "--out", "fixed.zip"]);
    if (supplied === "secret") {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      await check(fs, true);
    } else {
      assert.notEqual(result.exitCode, 0);
      assert.notEqual(result.exitCode, 16, "password must reach verification");
      await assert.rejects(statFusePath(fs, "/fixed.zip"), { code: "ENOENT" });
    }
    assert.deepEqual(await readFuseFile(fs, "/input.zip"), bytes);
  } finally { await fs.destroy(); }
});

for (const mode of ["F", "FF"]) test(`-${mode} still recovers a single archive without an end record`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const bytes = await fixture();
    await writeFuseFile(fs, "/input.zip", bytes.slice(0, -22));
    const result = await run(fs, [`-${mode}`, "input.zip", "--out", "fixed.zip"]);
    assert.equal(result.exitCode, 0, result.stderr);
    await check(fs);
  } finally { await fs.destroy(); }
});

for (const scenario of ["no resolver", "missing volume", "repeated volume", "output aliases volume", "total bytes"]) test(`split recovery refuses ${scenario} without modifying input`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const parts = await splitZipVolumes(await fixture(), 65536, limits, signal);
    for (const [disk, bytes] of parts.entries()) await writeFuseFile(fs, volumeName("/input.zip", disk, parts.length), bytes);
    const output = scenario === "output aliases volume" ? "input.z01" : "fixed.zip";
    const result = await run(fs, ["-FF", "input.zip", "--out", output], {
      ...(scenario === "total bytes" ? { limits: { maxArchiveBytes: Math.max(...parts.map(part => part.length)) } } : {}),
      ...(scenario === "no resolver" ? {} : { zipHost: { volume: ({ archive, disk, disks }) => scenario === "missing volume" ? undefined : scenario === "repeated volume" ? archive : volumeName(archive, disk, disks) } }),
    });
    assert.notEqual(result.exitCode, 0);
    for (const [disk, bytes] of parts.entries()) assert.deepEqual(await readFuseFile(fs, volumeName("/input.zip", disk, parts.length)), bytes);
    assert.equal((await readFuseDirectory(fs, "/")).length, parts.length);
  } finally { await fs.destroy(); }
});

test("-FF recovers encrypted split members after central-directory damage", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const parts = await splitZipVolumes(await fixture(true), 65536, limits, signal);
    const final = parts.at(-1)!;
    const view = new DataView(final.buffer, final.byteOffset, final.byteLength);
    view.setUint32(view.getUint32(final.length - 6, true), 0, true);
    for (const [disk, bytes] of parts.entries()) await writeFuseFile(fs, volumeName("/input.zip", disk, parts.length), bytes);
    const result = await run(fs, ["-FF", "-P", "secret", "input.zip", "--out", "fixed.zip"], { zipHost: { volume: ({ archive, disk, disks }) => volumeName(archive, disk, disks) } });
    assert.equal(result.exitCode, 0, result.stdout + result.stderr);
    await check(fs, true);
  } finally { await fs.destroy(); }
});
