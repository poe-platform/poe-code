import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdftotextCommands } from "../../src/commands/pdftotext/index.js";

test("published pdftohtml quiet mode suppresses errors without changing status", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftotextCommands());
  try {
    for (const flag of ["", "-q"]) {
      const result = await shell.exec(`pdftohtml ${flag} /missing.pdf -`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, flag ? "" : "I/O Error: Couldn't open file '/missing.pdf': No such file or directory.\n");
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
