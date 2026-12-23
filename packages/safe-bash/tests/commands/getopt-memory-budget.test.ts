import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createGetoptCommand } from "../../src/commands/getopt/index.js";

test("bundled getopt reserves and releases shared working memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("shared memory denied");
  const value = "x".repeat(512);
  let stdout = "";
  const context: CommandContext = {
    command: "getopt", args: ["-o", "a:", "--", "-a", value], cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() { assert.fail("unexpected stderr"); } },
    memoryBudget: { reserve() { throw reason; } },
  };
  const command = createGetoptCommand();
  await assert.rejects(async () => command.execute(context), error => error === reason);
  assert.equal(stdout, "");
  let reserved = 0;
  let released = 0;
  const result = await command.execute({
    ...context, memoryBudget: { reserve(bytes) {
      reserved += bytes;
      return () => { released += bytes; };
    } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(stdout, ` -a '${value}' --\n`);
  assert.ok(reserved > 0);
  assert.equal(released, reserved);
});
