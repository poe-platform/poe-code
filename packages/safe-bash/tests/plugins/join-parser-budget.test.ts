import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { joinCommands } from "../../src/commands/join/index.js";

test("bundled join charges repeated output options before reading empty files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", new Uint8Array());
  await writeFuseFile(fs, "/right", new Uint8Array());
  const shell = new Shell({ fs }).use(joinCommands({ limits: { maxSteps: 8 } }));
  try {
    const result = await shell.exec("join -o 0 -o 0 -o 0 -o 0 /left /right");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("step limit exceeded"), result.stderr);
  } finally { await shell.dispose(); }
});
