import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { spongeCommands } from "../../src/commands/sponge/index.js";

test("published sponge returns upstream I/O diagnostics through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(spongeCommands());
  try {
    const failed = await shell.exec("sponge missing/output", { stdin: "NEW" });
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.stdout, "");
    assert.equal(failed.stderr, "error opening output file: No such file or directory\n");
    const success = await shell.exec("sponge output", { stdin: "NEW" });
    assert.equal(success.exitCode, 0, success.stderr);
    assert.equal(success.stdout, "");
    assert.equal(success.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "NEW");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
