import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { createMktempCommands } from "../../src/commands/mktemp/index.js";
import { CommandRegistry, FsError } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled mktemp lets the filesystem decide whether a long name is available", async () => {
  const owner = createMemoryFuseFileSystem();
  let checkedName = "";
  const fs = new Proxy(owner, { get(target, key) {
    if (key === "lookup") return async (...args: Parameters<typeof owner.lookup>) => {
      checkedName = new TextDecoder().decode(args[1]);
      throw new FsError("ENOENT");
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const shell = new Shell({ fs, commands: new CommandRegistry(createMktempCommands()) });
  try {
    const prefix = "a".repeat(253);
    const result = await shell.exec(`mktemp -u ${prefix}XXX`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${checkedName}\n`);
    assert.ok(checkedName.startsWith(prefix));
    assert.equal(checkedName.length, 256);
    assert.deepEqual(await readFuseDirectory(owner, "/"), []);
  } finally {
    await shell.dispose();
  }
});
