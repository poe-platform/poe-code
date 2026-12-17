import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rgCommands } from "../../src/commands/rg/index.js";

test("published rg preserves text anchors and rejects invalid escapes through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("foo\nAfooz\nq\n");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(rgCommands());
  try {
    const anchored = await shell.exec("rg '\\Afoo\\z' input");
    assert.deepEqual({ exitCode: anchored.exitCode, stdout: anchored.stdout, stderr: anchored.stderr }, {
      exitCode: 0, stdout: "foo\n", stderr: "",
    });
    const invalid = await shell.exec("rg '\\q' input");
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /escape/u);
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  } finally { await shell.dispose(); }
});
