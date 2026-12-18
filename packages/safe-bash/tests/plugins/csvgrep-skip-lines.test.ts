import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

test("published csvgrep accepts Python skip counts in both shell execution paths", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  for (const [count, input] of [["-1", "x\na\n"], ["-0", "x\na\n"], ["١", "skip\nx\na\n"]] as const) {
    const result = await shell.exec(`csvgrep -cx -ma -K${count}`, { stdin: input });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "x\na\n");
    assert.equal(result.stderr, "");
    assert.equal(evalSyncCsvgrep(new TextEncoder().encode(input), ["-cx", "-ma", `-K${count}`]), "x\na\n");
  }
});
