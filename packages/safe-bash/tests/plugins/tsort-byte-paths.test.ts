import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, type FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tsortCommands } from "../../src/commands/tsort/index.js";

test("published tsort preserves filename bytes through shell arguments", async t => {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = {
    ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
  };
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C.UTF-8" } }).use(tsortCommands());
  t.after(() => shell.dispose());
  const path = new BytePath(Uint8Array.of(47, 255));
  await writeFuseFile(fs, path, Buffer.from("a b b c"));
  await writeFuseFile(fs, "/�", Buffer.from("wrong file"));
  for (const script of ["tsort $'\\xff'", "tsort $'/\\xff'"]) {
    const result = await shell.exec(script);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "a\nb\nc\n", ""]);
  }
  const missing = await shell.exec("tsort $'\\xfe'");
  assert.deepEqual([missing.exitCode, missing.stdout, missing.stderr],
    [1, "", "tsort: ''$'\\376': No such file or directory\n"]);
  assert.equal(Buffer.from(await readFuseFile(fs, path)).toString(), "a b b c");
  assert.equal(Buffer.from(await readFuseFile(fs, "/�")).toString(), "wrong file");
});
