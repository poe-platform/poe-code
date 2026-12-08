import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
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
    const backing = createMemoryFileSystem();
    await backing.mkdir("/work/bk/sub", { recursive: true });
    await backing.mkdir("/work/sub");
    await backing.writeFile(`/work/${file}`, Buffer.from("a\n"), { mode: 0o640 });
    await backing.writeFile(backup, Buffer.from("previous\n"), { mode: 0o600 });
    const result = await run(backing.fuse!, suffix, file);
    assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(Buffer.from(await backing.readFile(`/work/${file}`)).toString(), "b\n");
    assert.equal(Buffer.from(await backing.readFile(backup)).toString(), "a\n");
    assert.equal((await backing.stat(backup)).mode & 0o7777, 0o640);
  });

for (const suffix of ["bak_*", "*.orig"]) test(`sed creates a new ${suffix} backup`, async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/work/bk", { recursive: true });
  await fs.writeFile("/work/f1", Buffer.from("a\n"));
  assert.deepEqual(await run(fs.fuse!, suffix), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await fs.readFile(suffix === "bak_*" ? "/work/bak_f1" : "/work/f1.orig")).toString(), "a\n");
  assert.equal(Buffer.from(await fs.readFile("/work/f1")).toString(), "b\n");
});

for (const file of ["f1", "link"]) test(`sed expands the backup of ${file} with --follow-symlinks`, async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/work");
  await fs.writeFile("/work/f1", Buffer.from("a\n"));
  await fs.symlink!("f1", "/work/link");
  assert.deepEqual(await run(fs.fuse!, "bak_*", file, ["--follow-symlinks"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await fs.readFile("/work/bak_f1")).toString(), "a\n");
  assert.equal(Buffer.from(await fs.readFile("/work/f1")).toString(), "b\n");
  assert.equal((await fs.lstat("/work/link")).type, "symlink");
});

for (const existing of [false, true]) test(`sed refuses a swapped backup directory, existing=${existing}`, async () => {
  const backing = createMemoryFileSystem();
  await backing.mkdir("/work");
  await backing.mkdir("/private");
  await backing.writeFile("/work/f1", Buffer.from("a\n"), { mode: 0o640 });
  await backing.writeFile("/private/f1.bak", Buffer.from("secret\n"));
  if (existing) await backing.writeFile("/work/f1.bak", Buffer.from("previous\n"), { mode: 0o600 });
  let swapped = false;
  const core = backing.fuse!;
  const fs = { ...core, async open(...args: Parameters<typeof core.open>) {
    const fh = await core.open(...args);
    await backing.rename("/work", "/held");
    await backing.symlink!("/private", "/work");
    swapped = true;
    return fh;
  } };
  assert.notEqual((await run(fs, ".bak")).exitCode, 0);
  assert.equal(swapped, true);
  assert.equal(Buffer.from(await backing.readFile("/held/f1")).toString(), "a\n");
  assert.equal(Buffer.from(await backing.readFile("/private/f1.bak")).toString(), "secret\n");
  assert.deepEqual((await backing.readdir("/held")).map(entry => entry.name).sort(), existing ? ["f1", "f1.bak"] : ["f1"]);
  if (existing) assert.equal(Buffer.from(await backing.readFile("/held/f1.bak")).toString(), "previous\n");
});

for (const suffix of ["missing/*.bak", "*", "*\0"]) test(`sed preserves input on invalid backup ${JSON.stringify(suffix)}`, async () => {
  const fs = createMemoryFileSystem();
  await fs.mkdir("/work");
  await fs.writeFile("/work/f1", Buffer.from("a\n"));
  assert.notEqual((await run(fs.fuse!, suffix)).exitCode, 0);
  assert.equal(Buffer.from(await fs.readFile("/work/f1")).toString(), "a\n");
  assert.deepEqual((await fs.readdir("/work")).map(entry => entry.name), ["f1"]);
});

for (const [suffix, file, backup] of [
  ["bk/*.orig", "f1", "/work/bk/f1.orig"],
  ["bk/*", "sub/f1", "/work/bk/sub/f1"],
  ["/work/bk/*.orig", "f1", "/work/bk/f1.orig"],
  ["bk/*", "./f1", "/work/bk/f1"],
] as const) for (const existing of [false, true]) test(`sed refuses ${suffix} for ${file} before script writes, existing=${existing}`, async () => {
  const backing = createMemoryFileSystem();
  await backing.mkdir("/work/bk/sub", { recursive: true });
  await backing.mkdir("/work/sub");
  await backing.writeFile(`/work/${file}`, Buffer.from("a\n"));
  await backing.writeFile("/work/output", Buffer.from("keep\n"));
  if (existing) await backing.writeFile(backup, Buffer.from("previous\n"));
  const fs = backing.fuse!;
  let opened = false, published = false;
  const open = fs.open.bind(fs), publish = fs.publish!.bind(fs);
  fs.open = async (...args) => { opened = true; return open(...args); };
  fs.publish = async (...args) => { published = true; return publish(...args); };
  const result = await run(fs, suffix, file, [], "s/a/b/;w /work/output");
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /same directory/);
  assert.equal(opened, false);
  assert.equal(published, false);
  assert.equal(Buffer.from(await backing.readFile(`/work/${file}`)).toString(), "a\n");
  assert.equal(Buffer.from(await backing.readFile("/work/output")).toString(), "keep\n");
  if (existing) assert.equal(Buffer.from(await backing.readFile(backup)).toString(), "previous\n");
  else await assert.rejects(backing.readFile(backup), { code: "ENOENT" });
});

for (const alias of [false, true]) for (const existing of [false, true]) {
  test(`sed creates an independent backup snapshot, alias=${alias}, existing=${existing}`, async () => {
    const backing = createMemoryFileSystem();
    await backing.mkdir("/work");
    await backing.writeFile("/work/f1", Buffer.from("a\n"), { mode: 0o640 });
    const fs = backing.fuse!;
    const directory = await fs.lookup(fs.root, Buffer.from("work"));
    const original = await fs.lookup(directory.ino, Buffer.from("f1"));
    if (alias) await fs.link!(original.ino, directory.ino, Buffer.from("alias"));
    const old = existing ? await fs.publish!(directory.ino, Buffer.from("f1.bak"), toByteSource("previous\n"), { expected: null }) : undefined;
    const reader = await fs.open(original.ino, { access: "readwrite" });
    const oldReader = old && await fs.open(old.ino, { access: "readwrite" });
    try {
      assert.deepEqual(await run(fs, ".bak"), { exitCode: 0, stdout: "", stderr: "" });
      const snapshot = await fs.lookup(directory.ino, Buffer.from("f1.bak"));
      const replacement = await fs.lookup(directory.ino, Buffer.from("f1"));
      assert.notEqual(snapshot.ino, original.ino);
      assert.notEqual(snapshot.ino, old?.ino);
      assert.notEqual(snapshot.ino, replacement.ino);
      assert.equal(snapshot.attr.nlink, 1n);
      assert.equal(snapshot.attr.mode! & 0o7777, 0o640);
      assert.equal((await fs.getattr(original.ino, reader)).nlink, alias ? 1n : 0n);
      assert.equal(Buffer.from(await fs.read(original.ino, reader, 0n, 64)).toString(), "a\n");
      await fs.write!(original.ino, reader, 0n, Buffer.from("x"));
      if (old && oldReader) {
        assert.equal((await fs.getattr(old.ino, oldReader)).nlink, 0n);
        assert.equal(Buffer.from(await fs.read(old.ino, oldReader, 0n, 64)).toString(), "previous\n");
        await fs.write!(old.ino, oldReader, 0n, Buffer.from("z"));
      }
      assert.equal(Buffer.from(await backing.readFile("/work/f1.bak")).toString(), "a\n");
      assert.equal(Buffer.from(await backing.readFile("/work/f1")).toString(), "b\n");
      if (alias) assert.equal(Buffer.from(await backing.readFile("/work/alias")).toString(), "x\n");
    } finally { await fs.release(original.ino, reader); if (old && oldReader) await fs.release(old.ino, oldReader); await fs.destroy(); }
  });
}
