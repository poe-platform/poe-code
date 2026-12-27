import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { sortCommands } from "../src/commands/sort/index.js";

test("bundled sort keeps malformed hexadecimal exponents distinct from valid numbers", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(sortCommands());
  try {
    await writeFuseFile(fs, "/input", new TextEncoder().encode("0x1p 2\n2\n0x1p2\n"));
    for (const flags of ["-gs", "-gu", "-grs"]) {
      const result = await shell.exec(`sort ${flags} input`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, flags === "-grs" ? "0x1p2\n2\n0x1p 2\n" : "0x1p 2\n2\n0x1p2\n");
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
