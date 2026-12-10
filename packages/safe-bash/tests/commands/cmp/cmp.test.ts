import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { CommandRegistry } from "../../../src/contracts/index.js";
import { createCmpCommand, createCmpCommands, cmpCommands } from "../../../src/commands/cmp/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/shell.js";

test("opt-in definitions, plugin collision policy, and actual Shell invocation", async () => {
  assert.equal(createCmpCommand().name, "cmp");
  assert.deepEqual(createCmpCommands().map(command => command.name), ["cmp"]);
  const commands = new CommandRegistry(createCmpCommands());
  assert.throws(() => cmpCommands().setup({ commands } as never), /already registered/);
  cmpCommands({ replace: true }).setup({ commands } as never);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", Buffer.from("a\nb"));
  await writeFuseFile(fs, "/right", Buffer.from("a\nc"));
  const shell = new Shell({ fs: fs, env: { LC_ALL: "C" } }).use(cmpCommands());
  try {
    const result = await shell.exec("cmp /left /right");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "/left /right differ: char 3, line 2\n");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});
