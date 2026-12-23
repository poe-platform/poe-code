import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createGetoptCommand } from "../../src/commands/getopt/index.js";

test("bundled getopt honors its owning execution budget", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("execution budget denied");
  let stdout = "";
  const context: CommandContext = {
    command: "getopt", args: ["-o", "a:", "--", "-a", "value"], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() { assert.fail("unexpected stderr"); } },
    checkBudget() { throw reason; },
  };
  const command = createGetoptCommand();
  await assert.rejects(async () => command.execute(context), error => error === reason);
  assert.equal(stdout, "");
  assert.equal((await command.execute({ ...context, checkBudget() {} })).exitCode, 0);
  assert.equal(stdout, " -a 'value' --\n");
});
