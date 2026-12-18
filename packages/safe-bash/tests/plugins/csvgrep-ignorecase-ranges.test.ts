import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

for (const [regex, input, expected] of [
  ["(?i)[0-9]", "x\n7\n/\n:\na\n", "x\n7\n"],
  ["(?i)[A-z]", "x\n_\n@\n{\na\nK\n", "x\n_\na\nK\n"]
] as const) test(`published csvgrep filters ${regex} through the shell`, async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec(`csvgrep -cx -r '${regex}'`, { stdin: input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
  assert.equal(result.stderr, "");
});
