import test from "node:test";
import assert from "node:assert/strict";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { printfCommand } from "../../src/commands/basic.js";
import { splitCommands } from "../../src/commands/split/index.js";

test("published split supports large chunk counts through shell pipelines", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(splitCommands({ limits: { maxFiles: 2 } }));
  shell.register(printfCommand);
  try {
    const split = await shell.exec("printf ab | split -d -e -n9007199254740993");
    assert.equal(split.exitCode, 0, split.stderr);
    assert.equal(split.stdout, "");
    assert.equal(split.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/x0000000000000000")).toString(), "a");
    assert.equal(Buffer.from(await readFuseFile(fs, "/x0000000000000001")).toString(), "b");
    const selected = await shell.exec("printf ab | split -n2/9007199254740993");
    assert.equal(selected.exitCode, 0, selected.stderr);
    assert.equal(selected.stdout, "b");
    assert.equal(selected.stderr, "");
    const empty = await shell.exec("printf ab | split -n9007199254740993/9007199254740993");
    assert.equal(empty.exitCode, 0, empty.stderr);
    assert.equal(empty.stdout, "");
    assert.equal(empty.stderr, "");
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
