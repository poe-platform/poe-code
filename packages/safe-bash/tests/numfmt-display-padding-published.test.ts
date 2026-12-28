import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { numfmtCommands } from "../src/commands/numfmt/index.js";

test("bundled numfmt pads UTF-8 suffixes and localized grouping by display columns", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(numfmtCommands());
  try {
    for (const [script, stdout] of [
      ["LC_ALL=C.UTF-8 numfmt --padding=8 --suffix=😀 1", "     1😀\n"],
      ["LC_ALL=C.UTF-8 numfmt --format='字%-8.2fé' --suffix=é 1.25", "字1.25é   é\n"],
      ["LC_ALL='' LC_CTYPE=C.UTF-8 LC_NUMERIC=fr_FR.UTF-8 numfmt --grouping --padding=12 1234", "       1\u202f234\n"],
    ]) {
      const result = await shell.exec(script!);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdout);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
