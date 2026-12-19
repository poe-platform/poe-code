import assert from "node:assert/strict";
import test from "node:test";
import { jqCommands } from "../src/commands/jq/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled jq provides build metadata and keeps overrides within one invocation", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use(jqCommands());
  t.after(() => shell.dispose());
  const build = await shell.exec("jq --build-configuration");
  assert.equal(build.exitCode, 0, build.stderr);
  assert.ok(build.stdout.includes("--with-oniguruma=builtin"));
  for (const [command, stdout] of [
    ["jq -nc '$JQ_BUILD_CONFIGURATION | type'", '"string"\n'],
    ["jq -nr --arg JQ_BUILD_CONFIGURATION custom '$JQ_BUILD_CONFIGURATION'", "custom\n"],
    ["jq -nr '$JQ_BUILD_CONFIGURATION'", build.stdout],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  }
});
