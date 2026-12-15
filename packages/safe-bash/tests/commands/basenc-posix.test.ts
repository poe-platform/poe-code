import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { basencCommands } from "../../src/commands/basenc/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled basenc preserves the POSIX operand boundary", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode("66");
  await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }).use(basencCommands());
  try {
    for (const option of ["-d", "--help"]) {
      const result = await shell.exec(`POSIXLY_CORRECT= basenc --base16 /input ${option}`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
        1, "", `basenc: extra operand '${option}'\nTry 'basenc --help' for more information.\n`,
      ]);
    }
    const decoded = await shell.exec("POSIXLY_CORRECT= basenc --base16 -d /input");
    assert.deepEqual([decoded.exitCode, decoded.stdout, decoded.stderr], [0, "f", ""]);
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  } finally { await shell.dispose(); }
});
