import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { spongeCommands } from "../../src/commands/sponge/index.js";

// The installed command must work through the shell's filesystem capability view.
test("published sponge overwrites and appends when the provider cannot publish", async () => {
  const fs = createMemoryFuseFileSystem();
  delete fs.publish;
  const shell = new Shell({ fs, cwd: "/" }).use(spongeCommands());
  try {
    await writeFuseFile(fs, "/output", new TextEncoder().encode("OLD"));
    for (const [command, expected] of [["sponge output", "NEW"], ["sponge -a output", "NEWNEW"]]) {
      const result = await shell.exec(command!, { stdin: "NEW" });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), expected);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
