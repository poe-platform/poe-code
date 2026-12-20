import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSedCommand } from "../../src/commands/sed/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

test("bundled sed exposes GNU options through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const help = await shell.exec("sed --help");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.match(help.stdout, /--sandbox/);
  const version = await shell.exec("sed --version");
  assert.equal(version.exitCode, 0, version.stderr);
  assert.match(version.stdout, /Safe Bash/);
  const binary = await shell.exec("sed --binary 's/a/A/'", { stdin: "a\r\n" });
  assert.equal(binary.exitCode, 0, binary.stderr);
  assert.equal(binary.stdout, "A\r\n");
  const trace = await shell.exec("sed --debug 's/a(a)/X/' -E", { stdin: "aa\n" });
  assert.equal(trace.exitCode, 0, trace.stderr);
  assert.ok(trace.stdout.includes("  regex[1] = 1-2 'a'\n"));
  assert.ok(trace.stdout.endsWith("PATTERN: X\nEND-OF-CYCLE:\nX\n"));
  const append = await shell.exec("sed --debug -nz 'h;G'", { stdin: "aa\0" });
  assert.equal(append.exitCode, 0, append.stderr);
  assert.equal(append.stderr, "");
  assert.ok(append.stdout.endsWith("COMMAND: G\nPATTERN: aa\\o000aa\nEND-OF-CYCLE:\n"));
  await writeFuseFile(fs, "/out", Buffer.from("old"));
  const sandbox = await shell.exec("sed --sandbox 's/a/A/w /out'", { stdin: "a\n" });
  assert.equal(sandbox.exitCode, 1);
  assert.match(sandbox.stderr, /disabled in sandbox mode/);
  assert.equal(sandbox.stdout, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "old");
});

test("sed debug output retains the shell output quota", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, limits: { maxOutputBytes: 64 }, commands: new CommandRegistry([createSedCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await assert.rejects(shell.exec("sed --debug p", { stdin: "a\n" }), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
});
