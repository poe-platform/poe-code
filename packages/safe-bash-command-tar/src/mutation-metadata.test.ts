import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: string[]) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createTarCommand({ limits: { chunkSize: 4096 } }).execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const mode of ["r", "u"] as const) test(`tar ${mode} stages global metadata and streams directory entries`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/files");
  await writeFuseFile(fs, "/initial", Uint8Array.of(1));
  assert.equal((await run(fs, ["-cf", "/archive.tar", "initial"])).exitCode, 0);
  for (let index = 129; index >= 0; index--) await writeFuseFile(fs, `/files/${String(index).padStart(3, "0")}`, Uint8Array.of(index));
  let spills = 0;
  const view = new Proxy(fs, { get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      spills++;
      return fs.createAnonymous!(...args);
    };
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await run(view, [`-${mode}f`, "/archive.tar", "--sort=name", "files"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(spills > 0, "metadata must use owned scratch storage");
  const list = await run(fs, ["-tf", "/archive.tar"]);
  assert.equal(list.stdout, "initial\nfiles/\n" + Array.from({ length: 130 }, (_, index) => `files/${String(index).padStart(3, "0")}\n`).join(""));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["archive.tar", "files", "initial"]);
});


test("tar update consults backed archive times and leaves unchanged archives untouched", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/files");
  for (let index = 0; index < 130; index++) {
    const path = `/files/${String(index).padStart(3, "0")}`;
    await writeFuseFile(fs, path, Uint8Array.of(index));
    await setattrFusePath(fs, path, { atimeNs: 1_000_000_000n, mtimeNs: 1_000_000_000n });
  }
  assert.equal((await run(fs, ["-cf", "/archive.tar", "--sort=name", "files"])).exitCode, 0);
  const before = await readFuseFile(fs, "/archive.tar");
  assert.equal((await run(fs, ["-uf", "/archive.tar", "files"])).exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/archive.tar"), before);
  await writeFuseFile(fs, "/files/129", Uint8Array.of(255));
  await setattrFusePath(fs, "/files/129", { atimeNs: 2_000_000_000n, mtimeNs: 2_000_000_000n });
  const update = await run(fs, ["-uf", "/archive.tar", "files"]);
  assert.equal(update.exitCode, 0, update.stderr);
  const list = await run(fs, ["-tf", "/archive.tar"]);
  assert.equal(list.stdout.split("\n").filter(name => name === "files/129").length, 2);
  assert.equal(list.stdout.split("\n").filter(name => name === "files/000").length, 1);
});

test("tar append excludes only its owned staging while traversing the archive parent", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/original", Uint8Array.of(1));
  await mkdirFusePath(fs, "/.tar-mutation-user");
  await writeFuseFile(fs, "/.tar-mutation-user/keep", Uint8Array.of(2));
  await mkdirFusePath(fs, "/.zip-metadata-user");
  await writeFuseFile(fs, "/.zip-metadata-user/keep", Uint8Array.of(3));
  assert.equal((await run(fs, ["-cf", "/archive.tar", "original"])).exitCode, 0);
  const appended = await run(fs, ["-rf", "/archive.tar", "."]);
  assert.equal(appended.exitCode, 0, appended.stderr);
  const list = await run(fs, ["-tf", "/archive.tar"]);
  assert.ok(list.stdout.includes("./.tar-mutation-user/keep\n"));
  assert.ok(list.stdout.includes("./.zip-metadata-user/keep\n"));
  assert.equal(list.stdout.split("\n").length, 8);
});

test("tar append preserves hardlinks and duplicate-path rebinding after metadata spills", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/initial", Uint8Array.of(1));
  assert.equal((await run(fs, ["-cf", "/archive.tar", "initial"])).exitCode, 0);
  await mkdirFusePath(fs, "/files");
  for (let index = 0; index < 130; index++) await writeFuseFile(fs, `/files/${String(index).padStart(3, "0")}`, Uint8Array.of(index));
  await linkFusePath(fs, "/files/000", "/alias");
  const appended = await run(fs, ["-rf", "/archive.tar", "--sort=name", "--atime-preserve", "files", "files/000", "alias"]);
  assert.equal(appended.exitCode, 0, appended.stderr);
  await mkdirFusePath(fs, "/out");
  const extracted = await run(fs, ["-xf", "/archive.tar", "-C", "/out"]);
  assert.equal(extracted.exitCode, 0, extracted.stderr);
  assert.equal((await statFusePath(fs, "/out/files/000")).ino, (await statFusePath(fs, "/out/alias")).ino);
  assert.deepEqual(await readFuseFile(fs, "/out/alias"), Uint8Array.of(0));
});
