import assert from "node:assert/strict";
import test from "node:test";
import { FsError, mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { standardCommands } from "../../src/commands/index.js";

test("input redirects resolve each target once and release every lookup and handle", async t => {
  const fs = createMemoryFuseFileSystem();
  const cwd = "/a/b/c/d";
  for (const path of ["/a", "/a/b", "/a/b/c", cwd]) await mkdirFusePath(fs, path);
  await writeFuseFile(fs, `${cwd}/input`, new TextEncoder().encode("hello\n"));
  const shell = new Shell({ fs, cwd });
  t.after(() => shell.dispose());
  await shell.exec(":");
  const lookup = t.mock.method(fs, "lookup");
  const forget = t.mock.method(fs, "forget");
  const access = t.mock.method(fs, "access");
  const open = t.mock.method(fs, "open");
  const release = t.mock.method(fs, "release");
  const result = await shell.exec("for i in {1..100}; do : < input; done");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.equal(lookup.mock.callCount(), 504);
  assert.equal(forget.mock.callCount(), 504);
  assert.equal(access.mock.callCount(), 100);
  assert.equal(open.mock.callCount(), 100);
  assert.equal(release.mock.callCount(), 100);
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
