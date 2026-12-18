import assert from "node:assert/strict";
import test from "node:test";
import { createLocaleCommand } from "../../src/commands/locale/index.js";
import { createBytePipe, createCommandArguments, type CommandContext } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled locale propagates the shell execution budget before output", async () => {
  const sentinel = new Error("owning execution budget exhausted");
  let output = "";
  const sink = { async write(bytes: Uint8Array) { output += new TextDecoder().decode(bytes); } };
  const context: CommandContext = {
    command: "locale", args: createCommandArguments(["charmap"]).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: sink, stderr: sink, signal: new AbortController().signal,
    checkBudget() { throw sentinel; },
  };
  const command = createLocaleCommand();
  await assert.rejects(async () => command.execute(context), reason => reason === sentinel);
  assert.equal(output, "");
  let checks = 0;
  assert.deepEqual(await command.execute({ ...context, checkBudget() { checks++; } }), { exitCode: 0 });
  assert.equal(output, "UTF-8\n");
  assert.ok(checks > 1);
});
