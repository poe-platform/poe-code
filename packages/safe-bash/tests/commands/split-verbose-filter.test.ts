import test from "node:test";
import assert from "node:assert/strict";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { printfCommand } from "../../src/commands/basic.js";
import { streamCommands } from "../../src/commands/streams.js";
import { splitCommands } from "../../src/commands/split/index.js";

test("published split quotes verbose filter filenames through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(splitCommands());
  for (const command of streamCommands()) shell.register(command);
  shell.register(printfCommand);
  try {
    const result = await shell.exec("printf abcd | split --verbose -b2 --filter=cat - 'part $ '");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "executing with FILE='part $ aa'\nabexecuting with FILE='part $ ab'\ncd");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
