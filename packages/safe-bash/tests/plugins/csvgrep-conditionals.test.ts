import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { Shell } from "../../src/shell/shell.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

test("published csvgrep branches on capture participation in shell and sync execution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const input = "x\nab\nc\nac\nb\n";
  const regex = "^(a)?(?(1)b|c)$";
  const result = await shell.exec(`csvgrep -cx -r '${regex}'`, { stdin: input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "x\nab\nc\n");
  assert.equal(result.stderr, "");
  assert.equal(evalSyncCsvgrep(new TextEncoder().encode(input), ["-cx", "-r", regex]), result.stdout);
});
