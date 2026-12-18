import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { compilePythonSearch } from "safe-bash-command-csvkit/python-regex";
import { Shell } from "../../src/shell/shell.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

test("published csvgrep commits atomic groups through shell and sync execution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  for (const [regex, input, stdout] of [
    ["(?>a|ab)c", "x\nabc\nac\n", "x\nac\n"],
    ["(?:a|ab)c", "x\nabc\nac\n", "x\nabc\nac\n"],
    ["^(?>a*)a$", "x\na\naa\n", "x\n"],
    ["^(?>a*?)a$", "x\na\naa\n", "x\na\n"]
  ] as const) {
    const result = await shell.exec(`csvgrep -c1 -r '${regex}'`, { stdin: input });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(evalSyncCsvgrep(new TextEncoder().encode(input), ["-c1", "-r", regex]), stdout);
  }
});

test("bundled csvkit preserves atomic regex work limits", () => {
  assert.throws(() => compilePythonSearch("(?>a|ab)c", () => {}, 1, () => {}), /work budget/);
});
