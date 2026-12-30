import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand, type TarLimits } from "./index.js";
import { headerBytes, paxRecord } from "./format.js";
import fixtures from "./fixtures/interop.json" with { type: "json" };

async function run(fs: FuseFileSystem, args: string[], limits: Partial<TarLimits> = {}) {
  const values = createCommandArguments(args);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createTarCommand({ limits }).execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
    stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

// Recorded GNU tar 1.35 archives: six one-byte writes at 8 KiB intervals, then
// truncate to 56 KiB. GNU stores six 4 KiB extents plus a trailing zero extent.
for (const flavor of ["gnu", "0.0", "0.1", "1.0"] as const) test(`tar reads GNU sparse ${flavor} and its following regular member`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", gunzipSync(Buffer.from(fixtures.archives[flavor].gzip, "base64")));
    const listed = await run(fs, ["tf", "archive"]);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.equal(listed.stdout.toString(), fixtures.archives[flavor].listing);
    const expected = Buffer.alloc(fixtures.sparseSize);
    fixtures.sparseOffsets.forEach((offset, index) => { expected[offset] = 65 + index; });
    const extracted = await run(fs, ["xOf", "archive", "sparse"]);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.deepEqual(extracted.stdout, expected);
    await mkdirFusePath(fs, "/dest");
    const restored = await run(fs, ["xf", "archive", "-C", "/dest"]);
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/dest/sparse")), expected);
    assert.equal(Buffer.from(await readFuseFile(fs, "/dest/regular")).toString(), "neighbor\n");
    const compared = await run(fs, ["df", "archive", "-C", "/dest"]);
    assert.equal(compared.exitCode, 0, compared.stderr + compared.stdout.toString());
    const limited = await run(fs, ["xOf", "archive"], { maxEntryBytes: fixtures.sparseSize - 1 });
    assert.equal(limited.exitCode, 2);
    assert.match(limited.stderr, /entry byte limit/);
    assert.equal(limited.stdout.length, 0);
    const deleted = await run(fs, ["--delete", "-f", "archive", "regular"]);
    assert.equal(deleted.exitCode, 0, deleted.stderr);
    const after = await run(fs, ["xOf", "archive", "sparse"]);
    assert.equal(after.exitCode, 0, after.stderr);
    assert.deepEqual(after.stdout, expected);
  } finally { await fs.destroy(); }
});

test("tar lists special entries and selects regular members without creating devices", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", gunzipSync(Buffer.from(fixtures.archives.special.gzip, "base64")));
    const listed = await run(fs, ["tf", "archive"]);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.equal(listed.stdout.toString(), fixtures.archives.special.listing);
    const detailed = await run(fs, ["tvf", "archive"]);
    assert.equal(detailed.exitCode, 0, detailed.stderr);
    assert.deepEqual(detailed.stdout.toString().trimEnd().split("\n").map(line => line[0]), ["p", "c", "b", "d", "-"]);
    assert.match(detailed.stdout.toString(), /1,3/);
    await mkdirFusePath(fs, "/dest");
    const extracted = await run(fs, ["xf", "archive", "-C", "/dest", "regular", "directory"]);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/dest/regular")).toString(), "neighbor\n");
    assert.equal((await statFusePath(fs, "/dest/directory")).type, "directory");
    for (const member of ["pipe", "character", "block"]) {
      const rejected = await run(fs, ["xf", "archive", "-C", "/dest", member]);
      assert.equal(rejected.exitCode, 2);
      assert.match(rejected.stderr, /filesystem does not support.*(FIFO|device)/);
    }
    assert.equal((await readFuseDirectory(fs, "/dest")).length, 2);
  } finally { await fs.destroy(); }
});

for (const format of ["gnu", "v7", "ustar", "pax"]) test(`tar creates interoperable ${format} headers`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/regular", Buffer.from("neighbor\n"));
    const created = await run(fs, ["cf", "archive", `--format=${format}`, "--mtime=0", "regular"]);
    assert.equal(created.exitCode, 0, created.stderr);
    const archive = await readFuseFile(fs, "/archive");
    if (format !== "pax") assert.equal(Buffer.from(archive.subarray(257, 265)).toString(), format === "gnu" ? "ustar  \0" : format === "v7" ? "\0".repeat(8) : "ustar\0" + "00");
    const extracted = await run(fs, ["xOf", "archive"]);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.equal(extracted.stdout.toString(), "neighbor\n");
  } finally { await fs.destroy(); }
});

for (const [label, fields, diagnostic] of [
  ["overlapping extents", { "GNU.sparse.map": "2,2,3,1" }, /invalid GNU sparse extent/],
  ["extent past EOF", { "GNU.sparse.map": "2,2,12,1" }, /invalid GNU sparse extent/],
  ["wrong stored size", { "GNU.sparse.map": "2,1,8,1" }, /payload size mismatch/],
  ["wrong block count", { "GNU.sparse.numblocks": "3" }, /block count mismatch/],
  ["negative offset", { "GNU.sparse.map": "-1,2,8,1" }, /invalid GNU sparse number/],
  ["unsafe integer", { "GNU.sparse.size": "9007199254740992" }, /invalid GNU sparse number/],
  ["unsupported version", { "GNU.sparse.major": "2", "GNU.sparse.minor": "0" }, /unsupported GNU sparse version/],
  ["unsafe effective name", { "GNU.sparse.name": "../escape" }, /unsafe parent component/],
] as const) test(`tar rejects sparse ${label} before replacing an existing file`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const values: Record<string, string> = { "GNU.sparse.size": "12", "GNU.sparse.numblocks": "2", "GNU.sparse.map": "2,2,8,1" };
    Object.assign(values, fields);
    const metadata = Buffer.concat(Object.entries(values).map(([key, value]) => paxRecord(key, value)));
    const entry = { name: "sparse", type: "0", linkname: "", size: 3, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n };
    await writeFuseFile(fs, "/archive", Buffer.concat([
      headerBytes({ ...entry, name: "PaxHeader", type: "x", size: metadata.length }), metadata, Buffer.alloc((512 - metadata.length % 512) % 512),
      headerBytes(entry), Buffer.from("abc"), Buffer.alloc(509), Buffer.alloc(1024),
    ]));
    await writeFuseFile(fs, "/sparse", Buffer.from("keep"));
    const result = await run(fs, ["xf", "archive"]);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, diagnostic);
    assert.equal(Buffer.from(await readFuseFile(fs, "/sparse")).toString(), "keep");
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally { await fs.destroy(); }
});

for (const flavor of ["gnu", "0.0", "0.1", "1.0"] as const) test(`tar bounds sparse ${flavor} metadata and total expansion`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", gunzipSync(Buffer.from(fixtures.archives[flavor].gzip, "base64")));
    const total = await run(fs, ["xOf", "archive"], { maxTotalBytes: fixtures.sparseSize - 1 });
    assert.equal(total.exitCode, 2);
    assert.match(total.stderr, /total payload byte limit/);
    assert.equal(total.stdout.length, 0);
    const metadata = await run(fs, ["tf", "archive"], { maxPaxBytes: 128 });
    assert.equal(metadata.exitCode, 2);
    assert.match(metadata.stderr, /(sparse map|extended header) byte limit/);
    const selected = await run(fs, ["xOf", "archive", "regular"]);
    assert.equal(selected.exitCode, 0, selected.stderr);
    assert.equal(selected.stdout.toString(), "neighbor\n");
  } finally { await fs.destroy(); }
});

test("tar does not publish a truncated sparse file", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const archive = gunzipSync(Buffer.from(fixtures.archives.gnu.gzip, "base64"));
    await writeFuseFile(fs, "/archive", archive.subarray(0, 5000));
    await writeFuseFile(fs, "/sparse", Buffer.from("keep"));
    const result = await run(fs, ["xf", "archive"]);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /truncated archive/);
    assert.equal(Buffer.from(await readFuseFile(fs, "/sparse")).toString(), "keep");
  } finally { await fs.destroy(); }
});

test("tar GNU creation retains long names, long symlinks, Unicode and base-256 metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const name = "é".repeat(70);
    await writeFuseFile(fs, `/${name}`, Buffer.from("long"));
    await symlinkFusePath(fs, name, "/link");
    const created = await run(fs, ["cf", "archive", "--format=gnu", "--mtime=@-1", "--owner=2097152", name, "link"]);
    assert.equal(created.exitCode, 0, created.stderr);
    const listed = await run(fs, ["tvf", "archive"]);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.match(listed.stdout.toString(), /2097152\/0/);
    assert.match(listed.stdout.toString(), /1969-12-31 23:59/);
    await mkdirFusePath(fs, "/dest");
    const extracted = await run(fs, ["xf", "archive", "-C", "/dest"]);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, `/dest/${name}`)).toString(), "long");
    assert.equal(await readlinkFusePath(fs, "/dest/link"), name);
  } finally { await fs.destroy(); }
});

test("tar V7 rejects unrepresentable names without replacing the output archive", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const name = "a".repeat(101);
    await writeFuseFile(fs, `/${name}`, Buffer.from("new"));
    await writeFuseFile(fs, "/archive", Buffer.from("keep"));
    const result = await run(fs, ["cf", "archive", "--format=v7", name]);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /name does not fit V7 header/);
    assert.equal(Buffer.from(await readFuseFile(fs, "/archive")).toString(), "keep");
  } finally { await fs.destroy(); }
});

for (const endBlocks of [0, 1, 2]) test(`tar reads complete members with ${endBlocks} end blocks`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const header = headerBytes({ name: "file", type: "0", linkname: "", size: 3, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n });
    await writeFuseFile(fs, "/archive", Buffer.concat([header, Buffer.from("abc"), new Uint8Array(509 + endBlocks * 512)]));
    const listed = await run(fs, ["tf", "archive"]);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.equal(listed.stdout.toString(), "file\n");
    assert.equal(listed.stderr, endBlocks === 1 ? "tar: A lone zero block at 3\n" : "");
    const extracted = await run(fs, ["xf", "archive"]);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, "/file")).toString(), "abc");
  } finally { await fs.destroy(); }
});

for (const name of ["café", `${"é".repeat(60)}/${"界".repeat(30)}`]) test(`tar USTAR creation measures UTF-8 names in bytes: ${name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    if (name.includes("/")) await mkdirFusePath(fs, `/${name.slice(0, name.indexOf("/"))}`);
    await writeFuseFile(fs, `/${name}`, Buffer.from("neighbor"));
    const created = await run(fs, ["cf", "archive", "--format=ustar", name]);
    assert.equal(created.exitCode, 0, created.stderr);
    const listed = await run(fs, ["tf", "archive"]);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.equal(listed.stdout.toString(), `${name}\n`);
    const extracted = await run(fs, ["xOf", "archive"]);
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.equal(extracted.stdout.toString(), "neighbor");
  } finally { await fs.destroy(); }
});

for (const length of [0, 511, 513, 1023]) test(`tar still rejects an incomplete archive of ${length} bytes`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const header = headerBytes({ name: "file", type: "0", linkname: "", size: 3, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n });
    await writeFuseFile(fs, "/archive", Buffer.concat([header, Buffer.from("abc"), new Uint8Array(509)]).subarray(0, length));
    const listed = await run(fs, ["tf", "archive"]);
    assert.equal(listed.exitCode, 2);
    assert.match(listed.stderr, /truncated archive/);
  } finally { await fs.destroy(); }
});

test("tar rejects non-UTF-8 names without publishing a replacement-character path", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const header = headerBytes({ name: "file", type: "0", linkname: "", size: 0, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n });
    header[0] = 255;
    header.fill(32, 148, 156);
    header.set(Buffer.from(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `), 148);
    await writeFuseFile(fs, "/archive", Buffer.concat([header, new Uint8Array(1024)]));
    await mkdirFusePath(fs, "/dest");
    const extracted = await run(fs, ["xf", "archive", "-C", "dest"]);
    assert.equal(extracted.exitCode, 2);
    assert.match(extracted.stderr, /invalid UTF-8 archive name or metadata/);
    assert.deepEqual(await readFuseDirectory(fs, "/dest"), []);
  } finally { await fs.destroy(); }
});

test("tar USTAR rejects names exceeding the byte field without replacing the archive", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const name = "é".repeat(51);
    await writeFuseFile(fs, `/${name}`, Buffer.from("data"));
    await writeFuseFile(fs, "/archive", Buffer.from("existing"));
    const created = await run(fs, ["cf", "archive", "--format=ustar", name]);
    assert.equal(created.exitCode, 2);
    assert.match(created.stderr, /name does not fit USTAR header/);
    assert.equal(Buffer.from(await readFuseFile(fs, "/archive")).toString(), "existing");
  } finally { await fs.destroy(); }
});
