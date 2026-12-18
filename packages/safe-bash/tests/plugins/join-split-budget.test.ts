import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { joinCommands } from "../../src/commands/join/index.js";

for (const delimiter of [" ", "|"]) {
  test(`bundled join charges record splitting without joined output: ${delimiter}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/left", new TextEncoder().encode(Array<string>(16).fill("x").join(delimiter) + "\n"));
    await writeFuseFile(fs, "/right", new Uint8Array());
    const shell = new Shell({ fs }).use(joinCommands({ limits: { maxSteps: 16 } }));
    try {
      const result = await shell.exec(`join --nocheck-order ${delimiter === "|" ? "-t '|' " : ""}/left /right`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("step limit exceeded"), result.stderr);
    } finally { await shell.dispose(); }
  });
}
