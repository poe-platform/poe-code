import { mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

async function run(fs: FuseFileSystem, suffix: string, file = "f1", flags: string[] = [], program = "s/a/b/") {
  const values = createCommandArguments([`-i${suffix}`, ...flags, program, file]);
  let stdout = "", stderr = "";
  const result = await createSedCommand().execute({
    command: "sed", args: values.args, argumentValues: values, cwd: "/work", env: {},
    fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

  for (const [suffix, file, backup] of [
    ["bak_*", "f1", "/work/bak_f1"],
    ["*-*-*", "f1", "/work/f1-f1-f1"],
    [".bak", "sub/f1", "/work/sub/f1.bak"],
  ] as const) test(`sed backs up ${file} with ${suffix}`, async () => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/work/bk/sub", { recursive: true });
    await mkdirFusePath(backing, "/work/sub");
    await writeFuseFile(backing, `/work/${file}`, Buffer.from("a\n"), { mode: 0o640 });
    await writeFuseFile(backing, backup, Buffer.from("previous\n"), { mode: 0o600 });
    const result = await run(backing, suffix, file);
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(Buffer.from(await readFuseFile(backing, `/work/${file}`)).toString(), "b\n");
    assert.equal(Buffer.from(await readFuseFile(backing, backup)).toString(), "a\n");
    assert.equal((await statFusePath(backing, backup)).mode! & 0o7777, 0o640);
  });

for (const suffix of ["bak_*", "*.orig"]) test(`sed creates a new ${suffix} backup`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/bk", { recursive: true });
  await writeFuseFile(fs, "/work/f1", Buffer.from("a\n"));
  assert.deepEqual(await run(fs, suffix), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, suffix === "bak_*" ? "/work/bak_f1" : "/work/f1.orig")).toString(), "a\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/f1")).toString(), "b\n");
});

for (const file of ["f1", "link"]) test(`sed expands the backup of ${file} with --follow-symlinks`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/f1", Buffer.from("a\n"));
  await symlinkFusePath(fs, "f1", "/work/link");
  assert.deepEqual(await run(fs, "bak_*", file, ["--follow-symlinks"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/bak_f1")).toString(), "a\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/f1")).toString(), "b\n");
  assert.equal((await statFusePath(fs, "/work/link", { followFinal: false })).type, "symlink");
});

for (const existing of [false, true]) test(`sed refuses a swapped backup directory, existing=${existing}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  await mkdirFusePath(backing, "/private");
  await writeFuseFile(backing, "/work/f1", Buffer.from("a\n"), { mode: 0o640 });
  await writeFuseFile(backing, "/private/f1.bak", Buffer.from("secret\n"));
  if (existing) await writeFuseFile(backing, "/work/f1.bak", Buffer.from("previous\n"), { mode: 0o600 });
  let swapped = false;
  const core = backing;
  const fs = { ...core, async open(...args: Parameters<typeof core.open>) {
    const fh = await core.open(...args);
    await renameFusePath(backing, "/work", "/held");
    await symlinkFusePath(backing, "/private", "/work");
    swapped = true;
    return fh;
  } };
  assert.notEqual((await run(fs, ".bak")).exitCode, 0);
  assert.equal(swapped, true);
  assert.equal(Buffer.from(await readFuseFile(backing, "/held/f1")).toString(), "a\n");
  assert.equal(Buffer.from(await readFuseFile(backing, "/private/f1.bak")).toString(), "secret\n");
  assert.deepEqual((await readFuseDirectory(backing, "/held")).map(entry => new TextDecoder().decode(entry.name)).sort(), existing ? ["f1", "f1.bak"] : ["f1"]);
  if (existing) assert.equal(Buffer.from(await readFuseFile(backing, "/held/f1.bak")).toString(), "previous\n");
});

for (const suffix of ["missing/*.bak", "*", "*\0"]) test(`sed preserves input on invalid backup ${JSON.stringify(suffix)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/f1", Buffer.from("a\n"));
  assert.notEqual((await run(fs, suffix)).exitCode, 0);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/f1")).toString(), "a\n");
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)), ["f1"]);
});

for (const [suffix, file, backup] of [
  ["bk/*.orig", "f1", "/work/bk/f1.orig"],
  ["bk/*", "sub/f1", "/work/bk/sub/f1"],
  ["/work/bk/*.orig", "f1", "/work/bk/f1.orig"],
  ["bk/*", "./f1", "/work/bk/f1"],
  ["bk/../bk/*.orig", "f1", "/work/bk/f1.orig"],
  ["linked/*.orig", "f1", "/work/bk/f1.orig"],
  [".bak", "sub/../f1", "/work/f1.bak"],
  [".bak", "linked/f1", "/work/bk/f1.bak"],
] as const) for (const existing of [false, true]) test(`sed backs up ${file} into ${backup}, existing=${existing}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work/bk/sub", { recursive: true });
  await mkdirFusePath(backing, "/work/sub");
  await symlinkFusePath(backing, "bk", "/work/linked");
  await writeFuseFile(backing, `/work/${file}`, Buffer.from("a\n"), { mode: 0o640 });
  await writeFuseFile(backing, "/work/output", Buffer.from("keep\n"));
  if (existing) await writeFuseFile(backing, backup, Buffer.from("previous\n"));
  const result = await run(backing, suffix, file, [], "s/a/b/;w /work/output");
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(backing, `/work/${file}`)).toString(), "b\n");
  assert.equal(Buffer.from(await readFuseFile(backing, "/work/output")).toString(), "b\n");
  assert.equal(Buffer.from(await readFuseFile(backing, backup)).toString(), "a\n");
  assert.equal((await statFusePath(backing, backup)).mode! & 0o7777, 0o640);
});

for (const alias of [false, true]) for (const existing of [false, true]) {
  test(`TypeScript sed retains the original inode and writable handles in the backup, alias=${alias}, existing=${existing}`, async () => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, "/work");
    await writeFuseFile(backing, "/work/f1", Buffer.from("a\n"), { mode: 0o640 });
    const fs = backing;
    const directory = await fs.lookup(fs.root, Buffer.from("work"));
    const original = await fs.lookup(directory.ino, Buffer.from("f1"));
    if (alias) await fs.link!(original.ino, directory.ino, Buffer.from("alias"));
    const old = existing ? await fs.publish!(directory.ino, Buffer.from("f1.bak"), toByteSource("previous\n"), { expected: null }) : undefined;
    const reader = await fs.open(original.ino, { access: "readwrite" });
    const oldReader = old && await fs.open(old.ino, { access: "readwrite" });
    try {
      assert.deepEqual(await run(fs, ".bak"), { exitCode: 0, stdout: "", stderr: "" });
      const backup = await fs.lookup(directory.ino, Buffer.from("f1.bak"));
      const replacement = await fs.lookup(directory.ino, Buffer.from("f1"));
      assert.equal(backup.ino, original.ino);
      assert.notEqual(backup.ino, old?.ino);
      assert.notEqual(backup.ino, replacement.ino);
      assert.equal(backup.attr.nlink, alias ? 2n : 1n);
      assert.equal(backup.attr.mode! & 0o7777, 0o640);
      assert.equal((await fs.getattr(original.ino, reader)).nlink, alias ? 2n : 1n);
      assert.equal(Buffer.from(await fs.read(original.ino, reader, 0n, 64)).toString(), "a\n");
      await fs.write!(original.ino, reader, 0n, Buffer.from("x"));
      if (old && oldReader) {
        assert.equal((await fs.getattr(old.ino, oldReader)).nlink, 0n);
        assert.equal(Buffer.from(await fs.read(old.ino, oldReader, 0n, 64)).toString(), "previous\n");
        await fs.write!(old.ino, oldReader, 0n, Buffer.from("z"));
      }
      assert.equal(Buffer.from(await readFuseFile(backing, "/work/f1.bak")).toString(), "x\n");
      assert.equal(Buffer.from(await readFuseFile(backing, "/work/f1")).toString(), "b\n");
      if (alias) assert.equal(Buffer.from(await readFuseFile(backing, "/work/alias")).toString(), "x\n");
    } finally { await fs.release(original.ino, reader); if (old && oldReader) await fs.release(old.ino, oldReader); await fs.destroy(); }
  });
}

for (const [file, suffix, swappedPath, backup] of [
  ["f1", "bk/*.bak", "/work/bk", "/work/bk/f1.bak"],
  ["f1", "linked/*.bak", "/work/linked", "/work/bk/f1.bak"],
  ["f1", "sub/../bk/*.bak", "/work/sub", "/work/bk/f1.bak"],
  ["linked/f1", ".bak", "/work/linked", "/work/bk/f1.bak"],
] as const) test(`sed refuses changed ancestry for ${file} and ${suffix}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work/bk", { recursive: true });
  await mkdirFusePath(backing, "/work/sub");
  await mkdirFusePath(backing, "/private");
  await symlinkFusePath(backing, "bk", "/work/linked");
  await writeFuseFile(backing, `/work/${file}`, Buffer.from("a\n"));
  await writeFuseFile(backing, backup, Buffer.from("previous\n"));
  await writeFuseFile(backing, "/private/f1", Buffer.from("secret\n"));
  await writeFuseFile(backing, "/private/f1.bak", Buffer.from("secret backup\n"));
  let swapped = false;
  const fs = { ...backing, async open(...args: Parameters<typeof backing.open>) {
    const fh = await backing.open(...args);
    await renameFusePath(backing, swappedPath, "/work/held");
    await symlinkFusePath(backing, "/private", swappedPath);
    swapped = true;
    return fh;
  } };
  const result = await run(fs, suffix, file);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /EAGAIN/);
  assert.equal(swapped, true);
  const input = file === "linked/f1" ? "/work/bk/f1" : "/work/f1";
  const saved = swappedPath === "/work/bk" ? "/work/held/f1.bak" : backup;
  assert.equal(Buffer.from(await readFuseFile(backing, input)).toString(), "a\n");
  assert.equal(Buffer.from(await readFuseFile(backing, saved)).toString(), "previous\n");
  assert.equal(Buffer.from(await readFuseFile(backing, "/private/f1")).toString(), "secret\n");
  assert.equal(Buffer.from(await readFuseFile(backing, "/private/f1.bak")).toString(), "secret backup\n");
});
