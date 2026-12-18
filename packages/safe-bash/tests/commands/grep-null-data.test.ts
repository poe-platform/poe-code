import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { grepCommands } from "../../src/commands/grep/index.js";

// Recorded grep behavior: LF is ordinary data in NUL-delimited BRE/ERE
// records. Perl still requires dotall; -i selects the ergonomic VM.
for (const [command, stdout, exitCode] of [
  ["grep -zi 'a.b'", "a\nb\0", 0],
  ["grep -zEi 'a.b'", "a\nb\0", 0],
  ["grep -ziP 'a.b'", "", 1],
  ["grep -ziP '(?s)a.b'", "a\nb\0", 0],
  ["grep -i 'a.b'", "", 1],
] as const) test(`grep record delimiters: ${command}`, async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(grepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec(command, { stdin: "a\nb\0" });
  assert.equal(result.exitCode, exitCode);
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, "");
});
