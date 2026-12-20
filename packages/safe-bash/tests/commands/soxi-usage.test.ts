import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxiCommands } from "../../src/commands/soxi/index.js";

test("published soxi redirects no-argument usage and succeeds in a shell chain", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxiCommands());
  try {
    const result = await shell.exec("soxi > usage.txt && soxi --help && soxi -h");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    const usage = "Usage: soxi [-V[level]] [-T] [-t|-r|-c|-s|-d|-D|-b|-B|-p|-e|-a] FILE...\n";
    assert.equal(result.stdout, usage + usage);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/usage.txt")), usage);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
