import assert from "node:assert/strict";
import { test } from "node:test";
import { createEnvCommand } from "../../src/commands/env/index.js";
import { createCommandArguments, getCommandArguments, toByteSource, type CommandContext } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled env admits raw expansions before encoding or invoking a child", async t => {
  const value = "é".repeat(32);
  const encoder = new TextEncoder();
  const expected = encoder.encode(value);
  const incoming = createCommandArguments(["-S"]).withValues(["-S", encoder.encode("child ${X}")]);
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  const execute = t.mock.fn(async (child: CommandContext) => {
    assert.equal(child.command, "child");
    assert.deepEqual(getCommandArguments(child).bytes(0), expected);
    return { exitCode: 7 };
  });
  let stderr = "";
  const context: CommandContext = {
    command: "env", args: incoming.args, argumentValues: incoming,
    cwd: "/", env: { X: value }, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  const denied = await createEnvCommand({ execute, envSplitLimits: { bytes: 24 } }).execute(context);
  assert.equal(denied.exitCode, 125);
  assert.equal(stderr, "env: split-string byte limit exceeded (24)\n");
  assert.equal(execute.mock.callCount(), 0);
  assert.equal(encode.mock.calls.filter(call => call.arguments[0] === value).length, 0);
  stderr = "";
  const accepted = await createEnvCommand({ execute, envSplitLimits: { bytes: 10 + 5 + expected.length } }).execute(context);
  assert.equal(accepted.exitCode, 7);
  assert.equal(stderr, "");
  assert.equal(execute.mock.callCount(), 1);
});
