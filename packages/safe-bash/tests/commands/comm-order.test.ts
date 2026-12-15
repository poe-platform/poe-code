import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { commCommands } from "../../src/commands/comm/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../src/fs/readonly/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled comm starts default order checking after the first unpaired row", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", Buffer.from("b\nc\na\ne\n"));
  await writeFuseFile(fs, "/right", Buffer.from("b\nc\nd\ne\n"));
  const shell = new Shell({ fs: createReadOnlyFuseFileSystem(fs), env: { LC_ALL: "C" } }).use(commCommands());
  try {
    const result = await shell.exec("comm /left /right");
    assert.equal(result.stdout, "\t\tb\n\t\tc\na\n\td\n\t\te\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    const strict = await shell.exec("comm --check-order /left /right");
    assert.equal(strict.stdout, "\t\tb\n\t\tc\n");
    assert.equal(strict.stderr, "comm: file 1 is not in sorted order\n");
    assert.equal(strict.exitCode, 1);
  } finally {
    await shell.dispose();
  }
});
