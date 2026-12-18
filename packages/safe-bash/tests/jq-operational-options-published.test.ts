import assert from "node:assert/strict";
import test from "node:test";
import { jqCommands } from "../src/commands/jq/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled jq exposes metadata, operational help and test-file execution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use(jqCommands());
  t.after(() => shell.dispose());
  const build = await shell.exec("jq --build-configuration");
  assert.equal(build.exitCode, 0, build.stderr);
  assert.equal(build.stderr, "");
  assert.equal(build.stdout, "safe-bash-command-jq (TypeScript)\n");
  const help = await shell.exec("jq --help");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.ok(help.stdout.includes("--run-tests"));
  assert.ok(help.stdout.includes("--raw-output"));
  const suite = await shell.exec("jq --run-tests", { stdin: ".[]\n[1,2]\n1\n2\n\n" });
  assert.equal(suite.exitCode, 0, suite.stderr);
  assert.equal(suite.stderr, "");
  assert.equal(suite.stdout, "Test #1: '.[]' at line number 1\n1 of 1 tests passed (0 malformed, 0 skipped)\n");
});
