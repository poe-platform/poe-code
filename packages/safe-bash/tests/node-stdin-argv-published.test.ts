import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { nodeCommands } from "../src/commands/node/index.js";

test("bundled node preserves explicit and implicit stdin arguments", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(nodeCommands());
  try {
    await writeFuseFile(fs, "/script.cjs", new TextEncoder().encode("console.log(JSON.stringify(process.argv))"));
    for (const [command, expected] of [
      ["node - alpha --beta < /script.cjs", '["/virtual/bin/node","-","alpha","--beta"]\n'],
      ["node --input-type=module < /script.cjs", '["/virtual/bin/node"]\n'],
    ] as const) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
