import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { truncateCommand, truncateCommands } from "../../src/commands/truncate/index.js";

test("published retained truncate exposes complete help and Safe Bash identity", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use({ name: "truncate", setup(host) {
    host.commands.register(truncateCommand());
  } });
  t.after(() => shell.dispose());
  const help = await shell.exec("truncate --help");
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.includes("Units are K,M,G,T,P,E,Z,Y,R,Q (powers of 1024)"));
  assert.ok(help.stdout.includes("Binary prefixes can be used, too: KiB=K, MiB=M, and so on."));
  const version = await shell.exec("truncate --version");
  assert.deepEqual([version.exitCode, version.stdout, version.stderr],
    [0, "truncate (safe-bash; GNU coreutils 9.7 semantics)\n", ""]);
});

test("published truncate reports round-up overflow without resizing", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/ref");
  await writeFuseFile(fs, "/file", Uint8Array.of(1, 2, 3));
  const shell = new Shell({ fs, cwd: "/" }).use(truncateCommands({ seekEnd: () => (1n << 63n) - 1n }));
  t.after(() => shell.dispose());
  const result = await shell.exec("truncate -r/ref -s%2 /file /new");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "",
    "truncate: overflow extending size of file '/file'\ntruncate: overflow extending size of file '/new'\n"]);
  assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(1, 2, 3));
  assert.equal((await statFusePath(fs, "/new")).size, 0n);
});
