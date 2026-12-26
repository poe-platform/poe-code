import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvgrepCommands, evalSyncCsvgrep } from "../../src/commands/csvgrep/index.js";

const encoder = new TextEncoder();
test("sync csvgrep defers match-file acquisition to the command", () => {
  for (const args of [
    ["-cx", "-fmissing", "-ffound"],
    ["-n", "-fmissing"],
    ["-cx", "-ra", "-fmissing"],
    ["-cx", "-ffound"],
  ]) {
    assert.equal(evalSyncCsvgrep(encoder.encode("x\na\n"), args, () => encoder.encode("a\n")), undefined);
  }
  assert.equal(evalSyncCsvgrep(encoder.encode("x\na\n"), ["-cx", "-ma"]), "x\na\n");
});

test("bundled csvgrep preserves match-file failures through command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const input = encoder.encode("x\na\nb\n");
  await writeFuseFile(fs, "/input", input);
  const matches = encoder.encode("b \t\u00a0\r\nb\u001c");
  await writeFuseFile(fs, "/matches", matches);
  for (const flags of ["-cx -ra -f/missing", "-cx -f/missing -f/matches", "-n -f/missing"]) {
    for (const substitution of [false, true]) {
      const command = `csvgrep ${flags} /input`;
      const result = await shell.exec(substitution ? `result=$(${command})` : command);
      assert.equal(result.exitCode, 2, command);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /^usage: csvgrep /);
      assert.ok(result.stderr.endsWith("csvgrep: error: argument -f/--file: can't open '/missing': [Errno 2] No such file or directory: '/missing'\n"));
    }
  }
  const selected = await shell.exec("csvgrep -cx -f/matches /input");
  assert.deepEqual({ code: selected.exitCode, out: selected.stdout, err: selected.stderr },
    { code: 0, out: "x\nb\n", err: "" });
  const invalid = await shell.exec("csvgrep -cmissing -r'(' /input");
  assert.deepEqual({ code: invalid.exitCode, out: invalid.stdout, err: invalid.stderr },
    { code: 1, out: "", err: "ColumnIdentifierError: Column 'missing' is invalid. It is neither an integer nor a column name. Column names are: 'x'\n" });
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
  assert.deepEqual(await readFuseFile(fs, "/matches"), matches);
});
