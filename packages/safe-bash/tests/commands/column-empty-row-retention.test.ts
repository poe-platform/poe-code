import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { columnCommands } from "../../src/commands/column/index.js";

test("bundled column admits retained blank rows before rendering", async t => {
  for (const maxRetainedBytes of [80, 272]) {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() })
      .use(columnCommands({ limits: { maxRetainedBytes } }));
    t.after(() => shell.dispose());
    const result = await shell.exec("column -t -L", { stdin: "a\n\n\n\n" });
    if (maxRetainedBytes === 80) {
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "column: EFBIG: column retention limit exceeded\n");
    } else {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "a\n\n\n\n");
      assert.equal(result.stderr, "");
    }
  }
});
