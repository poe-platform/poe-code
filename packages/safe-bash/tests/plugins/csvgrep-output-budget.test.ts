import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

test("published csvgrep admits output batches within the configured retained allowance", async t => {
  for (const [retainedBytes, input, exitCode, output] of [
    [0, "x\na\n", 1, ""],
    [4096, "x\na\n", 0, "x\na\n"],
    [4096, "x\na\na\n", 1, "x\na\n"],
    [65536, "x\na\na\n", 0, "x\na\na\n"]
  ] as const) {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() })
      .use(csvgrepCommands({ limits: { retainedBytes } }));
    t.after(() => shell.dispose());
    const result = await shell.exec("csvgrep -cx -ma", { stdin: input });
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout, output);
  }
});
