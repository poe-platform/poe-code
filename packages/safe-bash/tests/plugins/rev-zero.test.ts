import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { revCommands } from "../../src/commands/rev/index.js";

test("published rev reverses NUL records through shell files and pipelines", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("ab\ncd\0é🙂\0tail");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs, env: { LC_ALL: "C.UTF-8" } }).use(revCommands());
  try {
    const reversed = await shell.exec("rev -0 input");
    assert.deepEqual({ exitCode: reversed.exitCode, stdout: reversed.stdout, stderr: reversed.stderr }, {
      exitCode: 0, stdout: "dc\nba\0🙂é\0liat", stderr: "",
    });
    const restored = await shell.exec("rev --zero input | rev -0 > output");
    assert.equal(restored.exitCode, 0, restored.stderr);
    assert.equal(restored.stdout, "");
    assert.equal(restored.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/output"), input);
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  } finally { await shell.dispose(); }
});
