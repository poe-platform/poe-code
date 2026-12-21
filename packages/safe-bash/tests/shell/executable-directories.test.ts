import assert from "node:assert/strict";
import { test } from "node:test";
import { createReadOnlyFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { standardCommands } from "../../src/commands/index.js";
import { metadataCommands } from "../../src/commands/metadata/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

const bytes = (value: string) => new TextEncoder().encode(value);

for (const provided of [false, true]) test(`registered executables are ordinary read-only files, provided devices=${provided}`, async t => {
  const backing = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: createReadOnlyFuseFileSystem(backing), ...(provided ? { deviceView: "provided" } : {}) })
    .use(standardCommands()).use(metadataCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("ls /bin; ls /usr/bin");
  assert.equal(result.exitCode, 0, result.stderr);
  const names = [...new Set([...shell.commands.list().map(command => command.name), "bash", "sh", "zsh"])].sort();
  assert.deepEqual(result.stdout.trimEnd().split("\n"), [...names, ...names]);
  assert.equal(names.includes("cd"), false);
  const inspected = await shell.exec("for dir in /bin /usr/bin; do test -f $dir/ls && test -x $dir/ls && stat -c '%a %f %F' $dir/ls; done; printf '%s\\n' /bin/l[s]; find /usr/bin -maxdepth 1 -name ls -type f");
  assert.equal(inspected.exitCode, 0, inspected.stderr);
  assert.equal(inspected.stdout, "555 816d regular empty file\n555 816d regular empty file\n/bin/ls\n/usr/bin/ls\n");
  for (const source of ["printf changed >/bin/ls", "rm /usr/bin/ls", "chmod 777 /bin/ls", "touch /bin/new"]) {
    assert.notEqual((await shell.exec(source)).exitCode, 0, source);
  }
  assert.equal((await shell.exec("/bin/echo bin; /usr/bin/echo usr; /bin/sh -c 'echo shell'")).stdout, "bin\nusr\nshell\n");
  assert.deepEqual(await readFuseDirectory(backing, "/"), []);
});

test("executable directories follow registry changes during and between executions", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands());
  t.after(() => shell.dispose());
  const tool = { name: "live-tool", execute: () => ({ exitCode: 23 }) };
  shell.register({ name: "add-tool", execute() { shell.commands.register(tool); return { exitCode: 0 }; } });
  shell.register({ name: "remove-tool", execute() { shell.commands.unregister(tool.name); return { exitCode: 0 }; } });
  assert.equal((await shell.exec("test ! -e /bin/live-tool || exit 41; add-tool; test -x /bin/live-tool && test -x /usr/bin/live-tool || exit 42; /bin/live-tool")).exitCode, 23);
  assert.equal((await shell.exec("remove-tool; test ! -e /bin/live-tool && test ! -e /usr/bin/live-tool")).exitCode, 0);
  assert.equal((await shell.exec("ls /bin")).stdout.includes("live-tool"), false);
  assert.equal((await shell.exec("/usr/bin/live-tool")).exitCode, 127);
});

test("per-execution filesystems receive the executable view and retain supplied writable entries", async t => {
  const initial = createMemoryFuseFileSystem(), supplied = createMemoryFuseFileSystem();
  await mkdirFusePath(supplied, "/bin");
  await writeFuseFile(supplied, "/bin/custom", bytes("before"));
  const shell = new Shell({ fs: initial }).use(standardCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("test -x /usr/bin/ls && test -x /bin/sh && test -w /bin && printf after >/bin/custom; cat /bin/custom", { fs: supplied });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "after");
  assert.deepEqual(await readFuseFile(supplied, "/bin/custom"), bytes("after"));
  await assert.rejects(statFusePath(supplied, "/bin/ls"), { code: "ENOENT" });
  assert.deepEqual(await readFuseDirectory(initial, "/"), []);
  assert.equal((await shell.exec("printf bad >/bin/ls", { fs: supplied })).exitCode, 1);
});

test("supplied executable files and symlinks remain live without injecting files", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(standardCommands());
  t.after(() => shell.dispose());
  assert.equal((await shell.exec("test -x /bin/sh")).exitCode, 0);
  await mkdirFusePath(fs, "/bin");
  await writeFuseFile(fs, "/script", bytes("#!/bin/sh\necho supplied\n"), { mode: 0o755 });
  await symlinkFusePath(fs, "/script", "/bin/custom");
  assert.equal((await shell.exec("/bin/custom")).stdout, "supplied\n");
  assert.equal((await shell.exec("ls /bin")).stdout.includes("custom\n"), true);
  await removeFusePath(fs, "/bin", { recursive: true });
  await mkdirFusePath(fs, "/bin");
  await writeFuseFile(fs, "/bin/replacement", bytes("#!/bin/sh\necho replacement\n"), { mode: 0o755 });
  assert.equal((await shell.exec("/bin/replacement")).stdout, "replacement\n");
  assert.equal((await shell.exec("test ! -e /bin/custom")).exitCode, 0);
  assert.equal((await shell.exec("printf output >/output")).exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes("output"));
  await assert.rejects(statFusePath(fs, "/bin/ls"), { code: "ENOENT" });
});
