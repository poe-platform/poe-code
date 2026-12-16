import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { evalSyncPathchk, pathchkCommands } from "../../src/commands/pathchk/index.js";

// The synchronous evaluator returns undefined to fall back to the command
// whenever a path needs a diagnostic or filesystem behavior it cannot check.
test("pathchk sync evaluation stops at operands and accepts long-option prefixes", () => {
  const stat = () => "missing" as const;
  for (const args of [
    ["-p", "valid", "--help"], ["--port", "valid"], ["-p", "--", "--help"],
  ]) assert.equal(evalSyncPathchk(args, "/", stat), "", JSON.stringify(args));
  for (const args of [
    ["--port", "name with space"], ["-P", "valid", "--help"],
    ["--unknown", "valid"],
  ]) assert.equal(evalSyncPathchk(args, "/", stat), undefined, JSON.stringify(args));
  assert.notEqual(evalSyncPathchk(["valid", "--help"], "/", stat), evalSyncPathchk(["--help"]));
  assert.equal(evalSyncPathchk(["--h"]), evalSyncPathchk(["--help"]));
  assert.equal(evalSyncPathchk(["--v"]), evalSyncPathchk(["--version"]));
});

test("pathchk options agree in direct execution and command substitutions", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(pathchkCommands());
  t.after(() => shell.dispose());
  for (const command of [
    "pathchk 'name with space' -p", "pathchk valid --help", "pathchk --port valid",
    "pathchk --port 'name with space'", "pathchk -P valid --help",
  ]) {
    const direct = await shell.exec(command);
    const substitution = await shell.exec(`result="$(${command})"`, {
      onState: state => { assert.equal(state.variables?.result, "", command); },
    });
    const failed = command.includes("--port '") || command.includes("-P");
    assert.equal(direct.exitCode, failed ? 1 : 0, command);
    assert.equal(direct.stdout, "", command);
    assert.equal(direct.stderr.length > 0, failed, command);
    assert.equal(substitution.exitCode, direct.exitCode, command);
    assert.equal(substitution.stdout, "", command);
    assert.equal(substitution.stderr, direct.stderr, command);
  }
});
