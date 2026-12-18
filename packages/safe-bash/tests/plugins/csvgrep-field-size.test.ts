import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

test("published csvgrep parses decimal field caps through shell transport and sync evaluation", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const input = "x\na\n", bytes = new TextEncoder().encode(input);
  for (const value of ["1_0", "+１_٠", " 10 "]) {
    const result = await shell.exec(`csvgrep -cx -ma --maxfieldsize='${value}'`, { stdin: input });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, input);
    assert.equal(evalSyncCsvgrep(bytes, ["-cx", "-ma", "-z", value]), input);
  }
  for (const value of ["0x10", "1e2", "1.0"]) {
    const result = await shell.exec(`csvgrep -cx -ma -z${value}`, { stdin: input });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "error: Invalid field size\n");
    assert.equal(evalSyncCsvgrep(bytes, ["-cx", "-ma", `-z${value}`]), undefined);
  }
  const capped = await shell.exec("csvgrep -cx -ma -z0_1", { stdin: "x\naa\n" });
  assert.equal(capped.exitCode, 1);
});
