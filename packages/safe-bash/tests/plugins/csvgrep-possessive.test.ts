import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { Shell } from "../../src/shell/shell.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

test("published csvgrep commits possessive repetition through shell and sync execution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const input = "x\na\naa\naaa\naaaa\nb\n";
  for (const [regex, stdout] of [
    ["^a{1,2}+a$", "x\naaa\n"],
    ["^a{1,2}a$", "x\naa\naaa\n"],
    ["^a*+a$", "x\n"]
  ]) {
    const result = await shell.exec(`csvgrep -c1 -r '${regex}'`, { stdin: input });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(evalSyncCsvgrep(new TextEncoder().encode(input), ["-c1", "-r", regex!]), stdout);
  }
});
