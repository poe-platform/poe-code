import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

test("csvgrep common controls use the command implementation instead of the sync shortcut", () => {
  const input = new TextEncoder().encode("x\na\n");
  for (const args of [["--add-bom", "-cx", "-ma"], ["-nV"], ["-n", "--help"], ["-n"], ["-nl", "--zero"]]) {
    assert.equal(evalSyncCsvgrep(input, args), undefined);
  }
  assert.equal(evalSyncCsvgrep(input, ["-cx", "-ma"]), "x\na\n");
});

test("published csvgrep preserves BOM bytes through redirects and handles version and help", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const input = new TextEncoder().encode("x\na\nb\n");
  await writeFuseFile(fs, "/input", input);
  const filtered = await shell.exec("csvgrep --add-bom -cx -ma /input > /output");
  assert.equal(filtered.exitCode, 0, filtered.stderr);
  assert.equal(filtered.stdout, "");
  assert.equal(filtered.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/output"), new TextEncoder().encode("\ufeffx\na\n"));
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
  const version = await shell.exec("csvgrep --add-bom -nV /missing");
  assert.equal(version.exitCode, 0, version.stderr);
  assert.equal(version.stdout, "csvgrep 2.2.0\n");
  assert.equal(version.stderr, "");
  const help = await shell.exec("csvgrep -n --help /input");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.ok(help.stdout.includes("--delimiter"));
  assert.ok(help.stdout.includes("--add-bom"));
  assert.equal(help.stderr, "");
});

test("published csvgrep names ignore line numbers through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("csvgrep -nl --zero", { stdin: "x,y\na,b\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "  0: x\n  1: y\n");
  assert.equal(result.stderr, "");
});
