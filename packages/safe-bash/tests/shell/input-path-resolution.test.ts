import assert from "node:assert/strict";
import test from "node:test";
import { FsError, mkdirFusePath, renameFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { standardCommands } from "../../src/commands/index.js";

for (const depth of [1, 8, 32]) test(`input redirects use depth plus file count lookups at depth ${depth}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const cwd = "/d".repeat(depth);
  await mkdirFusePath(fs, cwd, { recursive: true });
  for (let i = 1; i <= 64; i++) await writeFuseFile(fs, `${cwd}/row${i}`, new TextEncoder().encode(`${i}\n`));
  const shell = new Shell({ fs, cwd }).use(standardCommands());
  t.after(() => shell.dispose());
  const lookup = t.mock.method(fs, "lookup");
  const forget = t.mock.method(fs, "forget");
  const access = t.mock.method(fs, "access");
  const open = t.mock.method(fs, "open");
  const release = t.mock.method(fs, "release");
  const result = await shell.exec('sum=0; for i in {1..64}; do read -r x < "row$i"; ((sum+=x)); done; echo "$sum"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "2080\n", ""]);
  assert.equal(lookup.mock.callCount(), depth + 64);
  assert.equal(forget.mock.callCount(), lookup.mock.callCount());
  assert.equal(access.mock.callCount(), 64);
  assert.equal(open.mock.callCount(), 64);
  assert.equal(release.mock.callCount(), 64);
});

for (const operation of ["access", "open", "getattr", "fileInfo"] as const) {
  test(`input redirect cleans up after ${operation} fails`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new Uint8Array());
    const shell = new Shell({ fs });
    t.after(() => shell.dispose());
    await shell.exec(":");
    const lookup = t.mock.method(fs, "lookup");
    const forget = t.mock.method(fs, "forget");
    const open = t.mock.method(fs, "open");
    const release = t.mock.method(fs, "release");
    const original = fs[operation]!;
    Reflect.set(fs, operation, async (...args: unknown[]) => {
      if (args[0] !== fs.root) throw new FsError(operation === "access" ? "EACCES" : "EIO");
      return Reflect.apply(original, fs, args);
    });
    const result = await shell.exec(": < input");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /input/u);
    assert.equal(forget.mock.callCount(), lookup.mock.callCount());
    assert.equal(release.mock.callCount(), operation === "access" || operation === "open" ? 0 : 1);
    if (operation === "access") assert.equal(open.mock.callCount(), 0);
  });
}

test("input redirects preserve bytes through symlinks and directory shortcut behavior", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("hello\n"));
  await symlinkFusePath(fs, "/input", "/link");
  await mkdirFusePath(fs, "/dir");
  const shell = new Shell({ fs }).use(standardCommands());
  t.after(() => shell.dispose());
  const read = await shell.exec('read line < link; printf "%s\\n" "$line"');
  assert.deepEqual([read.exitCode, read.stdout, read.stderr], [0, "hello\n", ""]);
  const open = t.mock.method(fs, "open");
  const lookup = t.mock.method(fs, "lookup");
  const forget = t.mock.method(fs, "forget");
  const directory = await shell.exec(": < dir");
  assert.equal(directory.exitCode, 1);
  assert.match(directory.stderr, /dir: Is a directory/u);
  const shortcut = await shell.exec('value=$(< dir); printf "[%s]" "$value"');
  assert.deepEqual([shortcut.exitCode, shortcut.stdout, shortcut.stderr], [0, "[]", ""]);
  const missing = await shell.exec(": < missing");
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /missing: No such file or directory/u);
  assert.equal(open.mock.callCount(), 0);
  // The missing lookup did not acquire a reference.
  assert.equal(forget.mock.callCount(), lookup.mock.callCount() - 1);
});

test("input access cancellation keeps its reason and releases the resolved target", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array());
  const shell = new Shell({ fs });
  t.after(() => shell.dispose());
  await shell.exec(":");
  const controller = new AbortController();
  const reason = new Error("cancel input access");
  const lookup = t.mock.method(fs, "lookup");
  const forget = t.mock.method(fs, "forget");
  const open = t.mock.method(fs, "open");
  const access = fs.access;
  t.mock.method(fs, "access", async (...args: Parameters<typeof access>) => {
    if (args[0] === fs.root) return access(...args);
    controller.abort(reason);
    throw reason;
  });
  await assert.rejects(shell.exec(": < input", { signal: controller.signal }), error => error === reason);
  assert.equal(open.mock.callCount(), 0);
  assert.equal(forget.mock.callCount(), lookup.mock.callCount());
});

test("input redirects refresh each leaf across replacement, cwd rename and cd", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/child", { recursive: true });
  await mkdirFusePath(fs, "/replacement");
  await writeFuseFile(fs, "/work/input", new TextEncoder().encode("first\n"));
  await writeFuseFile(fs, "/work/child/input", new TextEncoder().encode("child\n"));
  const shell = new Shell({ fs, cwd: "/work" }).use(standardCommands());
  t.after(() => shell.dispose());
  shell.register({ name: "replace", async execute() {
    await renameFusePath(fs, "/work/input", "/work/old");
    await writeFuseFile(fs, "/work/input", new TextEncoder().encode("second\n"));
    await renameFusePath(fs, "/work", "/moved");
    await renameFusePath(fs, "/replacement", "/work");
    return { exitCode: 0 };
  } });
  const result = await shell.exec('read x < input; echo "$x"; replace; read x < input; echo "$x"; cd child; read x < input; echo "$x"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "first\nsecond\nchild\n", ""]);
});

test("relative input symlinks preserve absolute and parent targets and balanced cleanup", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/outside", new TextEncoder().encode("hello\n"));
  for (const [name, target] of [["absolute", "/outside"], ["relative", "../outside"], ["dangling", "missing"], ["loop", "loop"]]) {
    await symlinkFusePath(fs, target!, `/work/${name}`);
  }
  const shell = new Shell({ fs, cwd: "/work" }).use(standardCommands());
  t.after(() => shell.dispose());
  const lookup = t.mock.method(fs, "lookup");
  const forget = t.mock.method(fs, "forget");
  const open = t.mock.method(fs, "open");
  const release = t.mock.method(fs, "release");
  const read = await shell.exec('read a < absolute; read b < relative; echo "$a $b"');
  assert.deepEqual([read.exitCode, read.stdout, read.stderr], [0, "hello hello\n", ""]);
  const missing = await shell.exec(": < dangling");
  assert.equal(missing.exitCode, 1);
  assert.match(missing.stderr, /No such file or directory/u);
  const loop = await shell.exec(": < loop");
  assert.equal(loop.exitCode, 1);
  assert.match(loop.stderr, /Too many levels of symbolic links/u);
  assert.equal(forget.mock.callCount(), lookup.mock.callCount() - 1);
  assert.equal(open.mock.callCount(), 2);
  assert.equal(release.mock.callCount(), 2);
});

test("relative input symlinks keep full-path follow authorization", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/outside", new Uint8Array());
  await symlinkFusePath(fs, "/outside", "/work/link");
  const confirmed: string[] = [];
  const open = t.mock.method(fs, "open");
  const shell = new Shell({ cwd: "/work", fs: { ...fs, async confirmFollow(proof) {
    assert.equal(proof.root, fs.root);
    assert.equal(proof.confined, false);
    confirmed.push(new TextDecoder().decode(proof.operand));
    throw new FsError("EACCES");
  } } });
  t.after(() => shell.dispose());
  const result = await shell.exec(": < link");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Permission denied/u);
  assert.deepEqual(confirmed, ["/work/link"]);
  assert.equal(open.mock.callCount(), 0);
});

for (const pathLimits of [{ maxPathBytes: 10 }, { maxPathComponents: 1 }]) {
  test(`relative inputs preserve full pathname limits ${JSON.stringify(pathLimits)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/long-file", new Uint8Array());
    const shell = new Shell({ cwd: "/work", fs: { ...fs, pathLimits } });
    t.after(() => shell.dispose());
    const result = await shell.exec(": < long-file");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /ENAMETOOLONG/u);
  });
}

for (const retained of [true, false]) test(`input traversal preserves non-leaf paths with retained cwd ${retained}`, async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/input", new TextEncoder().encode("hello\n"));
  const { getpath: ignoredGetpath, ...untracked } = fs;
  const shell = new Shell({ cwd: "/work", fs: retained ? fs : untracked }).use(standardCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('for path in input ./input /work/input ../work/input; do read x < "$path"; echo "$x"; done');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "hello\n".repeat(4), ""]);
});
