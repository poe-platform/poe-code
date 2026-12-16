import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { installCommands } from "../../src/commands/install/index.js";

test("bundled install preserves shell byte operands and verbose names", async () => {
  const memory = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
  };
  const input = Uint8Array.of(1, 0, 255);
  await writeFuseFile(fs, new BytePath(Uint8Array.of(47, 255)), input);
  const shell = new Shell({ fs }).use(installCommands());
  try {
    const result = await shell.exec("install -v $'\\377' $'\\376'");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "''$'\\377' -> ''$'\\376'\n", ""]);
    assert.deepEqual(await readFuseFile(fs, new BytePath(Uint8Array.of(47, 254))), input);
  } finally { await shell.dispose(); }
});
