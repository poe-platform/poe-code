import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSedCommand } from "../../src/commands/sed/index.js";
import { CommandRegistry, writeText } from "../../src/contracts/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

test("bundled sed preserves error categories through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("a\n"));
  const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [script, exitCode, stdout] of [
    ["sed 's/a/'", 1, ""],
    ["sed -f /missing.sed", 4, ""],
    ["sed -i p", 4, ""],
    ["sed -n p /missing /input", 2, "a\n"],
  ] as const) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.notEqual(result.stderr, "");
  }
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "a\n");
});

test("bundled sed evaluates scripts with virtual commands and file redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([
    createSedCommand(),
    { name: "emit", async execute(context) { await writeText(context.stdout, "nested\n"); return { exitCode: 0 }; } },
  ]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("sed 's|x|emit > /created; emit|e'", { stdin: "x\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "nested\n");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/created")).toString(), "nested\n");
});

test("bundled sed reads and writes records with multiline matching", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/read", Buffer.from("extra\n"));
  const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("sed -e 'v 4.9' -e 'N;s/^b/X/M' -e 'W /first' -e 'R /read'", { stdin: "a\nb\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\nX\nextra\n");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/first")).toString(), "a\n");
});

test("sed shell evaluation retains the owning output quota", async t => {
  const fs = createMemoryFuseFileSystem();
  let invoked = false;
  const shell = new Shell({ fs, limits: { maxOutputBytes: 4 }, commands: new CommandRegistry([
    createSedCommand(),
    { name: "emit", async execute(context) { invoked = true; await writeText(context.stdout, "too large\n"); return { exitCode: 0 }; } },
  ]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await assert.rejects(shell.exec("sed e", { stdin: "emit\n" }), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  assert.equal(invoked, true);
});

test("bundled sed moves in-place backups through a directory symlink", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/archive");
  await symlinkFusePath(fs, "archive", "/backups");
  await writeFuseFile(fs, "/file", Buffer.from("a\n"));
  const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("sed -i'/backups*' 's/a/b/' /file");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/file")).toString(), "b\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/archive/file")).toString(), "a\n");
});
