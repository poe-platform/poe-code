import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "safe-bash-contracts/filesystem";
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

for (const [command, stdout] of [
  ["grep -zc hit", "2\n"],
  ["grep -zc hit one two", "one:2\ntwo:0\n"],
  ["grep -zcZ hit one two", "one\0" + "2\ntwo\0" + "0\n"],
] as const) test(`bundled grep count summaries: ${command}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C" } }).use(grepCommands());
  t.after(() => shell.dispose());
  const input = "hit\0miss\0hit\0";
  await writeFuseFile(fs, "/one", new TextEncoder().encode(input));
  await writeFuseFile(fs, "/two", new TextEncoder().encode("miss\0"));
  const result = await shell.exec(command, { stdin: input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(result.stdout), Buffer.from(stdout));
});
