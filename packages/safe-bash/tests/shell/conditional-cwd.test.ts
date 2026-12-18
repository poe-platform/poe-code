import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, renameFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { setup } from "./helpers.js";

for (const depth of [1, 48]) test(`relative file tests resolve cwd once at depth ${depth}`, async t => {
  const cwd = "/d".repeat(depth);
  const { fs, shell } = setup({ cwd });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, cwd, { recursive: true });
  for (let i = 0; i < 100; i++) await writeFuseFile(fs, `${cwd}/f${i}`, new Uint8Array([65]));
  const lookup = t.mock.method(fs, "lookup");
  const forget = t.mock.method(fs, "forget");
  const result = await shell.exec('for ((i=0;i<100;i++)); do [[ -f f$i ]] || break; done; say "$i"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "100\n");
  assert.equal(result.stderr, "");
  assert.equal(lookup.mock.callCount(), depth + 100);
  assert.equal(forget.mock.callCount(), lookup.mock.callCount());
});

test("relative file tests follow cwd changes and refresh each child", async t => {
  const { fs, shell } = setup({ cwd: "/work" });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work/child", { recursive: true });
  await writeFuseFile(fs, "/work/file", new Uint8Array([1]));
  shell.commands.register({ name: "move-work", async execute() {
    await renameFusePath(fs, "/work", "/moved");
    return { exitCode: 0 };
  } });
  const result = await shell.exec(`
    [[ -s file && ! -e missing ]] || exit 1
    : >file
    [[ -f file && ! -s file ]] || exit 2
    : >missing
    [[ -f missing ]] || exit 3
    cd child
    [[ ! -e file ]] || exit 4
    : >file
    [[ -f file ]] || exit 5
    cd ..
    move-work
    [[ -f file && -f missing && -d child && -f child/file ]] || exit 6
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
});

test("relative file tests preserve symlinks, missing children and pathname traversal", async t => {
  const { fs, shell } = setup({ cwd: "/work" });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/outside", new Uint8Array([1]));
  await symlinkFusePath(fs, "/outside", "/work/absolute");
  await symlinkFusePath(fs, "../outside", "/work/relative");
  await symlinkFusePath(fs, "missing", "/work/dangling");
  await symlinkFusePath(fs, "loop", "/work/loop");
  const result = await shell.exec(`
    [[ -L absolute && -f absolute && -h relative && -s relative
      && -L dangling && ! -e dangling && ! -f loop && ! -e missing
      && -d . && -d .. && -f ../outside && -f ./absolute && ! -d absolute/ ]]
  `);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
});

test("relative symlink tests retain full-path follow confirmation", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/outside", new Uint8Array([1]));
  await symlinkFusePath(fs, "/outside", "/work/link");
  const confirmed: string[] = [];
  const shell = new Shell({ cwd: "/work", fs: { ...fs, async confirmFollow(proof) {
    assert.equal(proof.root, fs.root);
    assert.equal(proof.confined, false);
    confirmed.push(new TextDecoder().decode(proof.operand));
    throw new FsError("EACCES");
  } } });
  t.after(() => shell.dispose());
  const result = await shell.exec("[[ -L link && ! -f link ]]");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(confirmed, ["/work/link"]);
});

test("filesystems without retained cwd support use full-path tests", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/file", new Uint8Array([1]));
  const { getpath: ignoredGetpath, ...untracked } = fs;
  const shell = new Shell({ cwd: "/work", fs: untracked });
  t.after(() => shell.dispose());
  const lookup = t.mock.method(untracked, "lookup");
  const result = await shell.exec("[[ -f file ]]; [[ -f file ]]");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(lookup.mock.callCount(), 4);
});

for (const pathLimits of [{ maxPathBytes: 10 }, { maxPathComponents: 1 }]) {
  test(`relative predicates preserve full pathname limits ${JSON.stringify(pathLimits)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/long-file", new Uint8Array([1]));
    const shell = new Shell({ cwd: "/work", fs: { ...fs, pathLimits } });
    t.after(() => shell.dispose());
    await assert.rejects(shell.exec("[[ -f long-file ]]"), { code: "ENAMETOOLONG" });
  });
}

for (const failure of ["cancel", "budget"]) test(`relative predicates release their lookups on ${failure}`, async t => {
  const { fs, shell } = setup({ cwd: "/work", ...(failure === "budget" ? { limits: { maxFileSystemOperations: 2 } } : {}) });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/file", new Uint8Array([1]));
  const controller = new AbortController();
  const reason = new Error("cancel file predicate");
  const lookup = fs.lookup.bind(fs);
  let retained = 0;
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const child = await lookup(...args);
    retained++;
    if (failure === "cancel" && new TextDecoder().decode(args[1]) === "file") controller.abort(reason);
    return child;
  });
  const forget = fs.forget.bind(fs);
  t.mock.method(fs, "forget", async (...args: Parameters<typeof forget>) => {
    retained -= args[1];
    return forget(...args);
  });
  await assert.rejects(shell.exec("for i in 1 2 3; do [[ -f file ]]; done", { signal: controller.signal }),
    error => failure === "cancel" ? error === reason : error instanceof ShellLimitError && error.limit === "maxFileSystemOperations");
  assert.equal(retained, 0);
});
