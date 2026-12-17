import test from "node:test";
import assert from "node:assert/strict";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { printfCommand } from "../../src/commands/basic.js";
import { streamCommands } from "../../src/commands/streams.js";
import { splitCommands } from "../../src/commands/split/index.js";

test("published split preserves filter status through shell pipelines", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(splitCommands());
  for (const command of streamCommands()) shell.register(command);
  shell.register(printfCommand);
  try {
    const failure = await shell.exec("printf abcd | split -b2 --filter='exit 7'");
    assert.equal(failure.exitCode, 7);
    assert.equal(failure.stdout, "");
    assert.equal(failure.stderr, "split: filter exited with status 7\n");
    const success = await shell.exec("printf abcd | split -b2 --filter='cat'");
    assert.equal(success.exitCode, 0);
    assert.equal(success.stdout, "abcd");
    assert.equal(success.stderr, "");
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
