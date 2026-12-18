import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";
import { createFmtCommand } from "../../src/commands/fmt/index.js";

test("fmt bundled command reserves yielded output alongside its source and batch", async () => {
  const input = "a".repeat(6264);
  for (const retainedBytes of [32768, 33792]) {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry([createFmtCommand({ limits: { retainedBytes } })]) });
    try {
      const result = await shell.exec("fmt", { stdin: input });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], retainedBytes === 32768
        ? [1, "", "fmt: source chunk retention limit exceeded\n"]
        : [0, input + "\n", ""]);
    } finally { await shell.dispose(); }
  }
});
