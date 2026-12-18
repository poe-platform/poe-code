import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { Shell } from "../../src/shell/shell.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

test("published csvgrep resolves Unicode names through shell and sync execution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const input = "x\na\nb\n";
  const regex = String.raw`\N{LATIN SMALL LETTER A}`;
  const result = await shell.exec(`csvgrep -c1 -r '${regex}'`, { stdin: input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "x\na\n");
  assert.equal(result.stderr, "");
  assert.equal(evalSyncCsvgrep(new TextEncoder().encode(input), ["-c1", "-r", regex]), result.stdout);
  const invalid = await shell.exec(String.raw`csvgrep -c1 -r '\N{UNKNOWN NAME}'`, { stdin: input });
  assert.notEqual(invalid.exitCode, 0);
  assert.equal(invalid.stdout, "");
  assert.notEqual(invalid.stderr, "");
});
