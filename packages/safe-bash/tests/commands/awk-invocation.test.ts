import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk preserves namespace scope through includes and separate sources", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  try {
    for (const [path, source] of Object.entries({
      "/main.awk": '@namespace "app"\n@include "/helper.awk"\nfunction caller() { return 9 }',
      "/helper.awk": '@namespace "lib"\n@include "/leaf.awk"\nfunction helper() { return awk::leaf() }',
      "/leaf.awk": 'function leaf() { return 7 }',
    })) await writeFuseFile(fs, path, new TextEncoder().encode(source));
    const result = await shell.exec(`awk -f /main.awk -e 'function second() { return 11 } BEGIN { print lib::helper(), app::caller(), awk::second() }'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "7 9 11\n");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("published awk exposes invocation modes and VFS program inspection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { AWKPATH: "/lib" } }).use(awkCommands());
  try {
    const version = await shell.exec("awk --version");
    assert.equal(version.exitCode, 0, version.stderr);
    assert.match(version.stdout, /Safe Bash awk/);
    const portable = await shell.exec("awk --posix 'BEGIN { print 010 }'");
    assert.equal(portable.exitCode, 0, portable.stderr);
    assert.equal(portable.stdout, "10\n");
    await mkdirFusePath(fs, "/lib");
    await writeFuseFile(fs, "/lib/main.awk", new TextEncoder().encode('BEGIN {\nx=1\nx++\nprint x\n}'));
    await writeFuseFile(fs, "/debug", new TextEncoder().encode("break 3\nrun\nprint x\ncontinue\nquit\n"));
    const result = await shell.exec("awk --debug=/debug --profile=/profile -f main");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "x = 1\n2\n");
    assert.match(new TextDecoder().decode(await readFuseFile(fs, "/profile")), /1\s+print x/);
  } finally { await shell.dispose(); await fs.destroy(); }
});
